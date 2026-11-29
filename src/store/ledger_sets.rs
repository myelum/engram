//! Copy-on-write 32-bucket sealed set persistence and full hash verification for `engram.db`.

use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{Connection, OptionalExtension, Transaction, params};

use crate::contract::{
    DomainError, ErrorCode, EvidenceRef, MemoryKind, StoryStatus, TicketKind, VerificationStatus,
};
use crate::core::ledger::{
    MemoryRevPreimage, NUM_BUCKETS, TicketRevPreimage, bucket_index, hash_edge_bucket,
    hash_id_rev_bucket, hash_memory_rev, hash_memory_text, hash_set_root, hash_ticket_rev,
};
use crate::core::tickets::TicketRecord;
use crate::store::map_sqlite_read_err;

/// Full hydrated memory revision row read from `memory_rev` + `memory_text`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredMemoryRev {
    pub rev: [u8; 32],
    pub id: String,
    pub kind: MemoryKind,
    pub text_id: i64,
    pub text_hash: [u8; 32],
    pub text: String,
    pub story: Option<String>,
    pub archived: bool,
    pub pinned: bool,
    pub last_touch: i64,
    pub origin: String,
    pub verification_status: VerificationStatus,
    pub evidence: Option<EvidenceRef>,
    pub supersedes: Vec<String>,
    pub contradicts: Vec<String>,
    pub scope_paths: Vec<String>,
}

/// Full hydrated ticket revision row read from `ticket_rev`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredTicketRev {
    pub rev: [u8; 32],
    pub record: TicketRecord,
}

/// Sealed set table family descriptor for the 3 id->rev sets.
#[derive(Debug, Clone, Copy)]
pub enum IdSetKind {
    ActiveMemory,
    ArchivedMemory,
    Ticket,
}

impl IdSetKind {
    const fn tables(
        self,
    ) -> (
        &'static str,
        &'static str,
        &'static str,
        &'static str,
        &'static str,
    ) {
        match self {
            Self::ActiveMemory => (
                "active_memory_set_roots",
                "active_memory_buckets",
                "active_memory_bucket_members",
                "engram.v1.bucket.active_memory",
                "engram.v1.set.active_memory",
            ),
            Self::ArchivedMemory => (
                "archived_memory_set_roots",
                "archived_memory_buckets",
                "archived_memory_bucket_members",
                "engram.v1.bucket.archived_memory",
                "engram.v1.set.archived_memory",
            ),
            Self::Ticket => (
                "ticket_set_roots",
                "ticket_buckets",
                "ticket_bucket_members",
                "engram.v1.bucket.ticket",
                "engram.v1.set.ticket",
            ),
        }
    }
}

/// Fixed 32-element radix bucket digest array.
pub type BucketHashes = [[u8; 32]; NUM_BUCKETS];
/// Genesis empty set root digests `(active, archived, ticket, edge)`.
pub type EmptySetRoots = ([u8; 32], [u8; 32], [u8; 32], [u8; 32]);
/// Loaded id-to-revision map plus its 32 bucket digests.
pub type LoadedIdSet = (BTreeMap<String, [u8; 32]>, BucketHashes);
/// Loaded edge set plus its 32 bucket digests.
pub type LoadedEdgeSet = (BTreeSet<(String, String)>, BucketHashes);

/// Converts a SQLite 32-byte BLOB into `[u8; 32]`.
pub fn blob_to_hash(bytes: &[u8]) -> Result<[u8; 32], DomainError> {
    if bytes.len() != 32 {
        return Err(DomainError::new(
            ErrorCode::Corrupt,
            "stored hash blob is not 32 bytes",
        ));
    }
    let mut out = [0u8; 32];
    out.copy_from_slice(bytes);
    Ok(out)
}

/// Unpacks a 1024-byte `buckets` BLOB into 32 bucket hashes.
pub fn unpack_buckets(blob: &[u8]) -> Result<BucketHashes, DomainError> {
    let (chunks, rem) = blob.as_chunks::<32>();
    if !rem.is_empty() || chunks.len() != NUM_BUCKETS {
        return Err(DomainError::new(
            ErrorCode::Corrupt,
            "stored set bucket vector is not 1024 bytes",
        ));
    }
    let mut out = [[0u8; 32]; NUM_BUCKETS];
    out.copy_from_slice(chunks);
    Ok(out)
}

/// Packs 32 bucket hashes into a 1024-byte BLOB.
#[must_use]
pub fn pack_buckets(buckets: &BucketHashes) -> Vec<u8> {
    let mut buf = Vec::with_capacity(NUM_BUCKETS * 32);
    for b in buckets {
        buf.extend_from_slice(b);
    }
    buf
}

/// Seeds empty 32-bucket sets for genesis snapshot and returns `(active, archived, ticket, edge)` roots.
pub fn seed_empty_sets(tx: &Transaction<'_>) -> Result<EmptySetRoots, DomainError> {
    let active = write_empty_id_set(tx, IdSetKind::ActiveMemory)?;
    let archived = write_empty_id_set(tx, IdSetKind::ArchivedMemory)?;
    let ticket = write_empty_id_set(tx, IdSetKind::Ticket)?;
    let edge = write_empty_edge_set(tx)?;
    Ok((active, archived, ticket, edge))
}

fn write_empty_id_set(tx: &Transaction<'_>, kind: IdSetKind) -> Result<[u8; 32], DomainError> {
    let (roots_tbl, buckets_tbl, _, bucket_tag, set_tag) = kind.tables();
    let empty_bucket = hash_id_rev_bucket(bucket_tag, &[]);
    let mut buckets = [[0u8; 32]; NUM_BUCKETS];
    for (idx, slot) in buckets.iter_mut().enumerate() {
        *slot = empty_bucket;
        let sql = format!(
            "INSERT OR IGNORE INTO {buckets_tbl} (bucket_hash, bucket_idx) VALUES (?1, ?2)"
        );
        tx.execute(&sql, params![empty_bucket.as_slice(), idx as i64])
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed seeding empty bucket"))?;
    }
    let root = hash_set_root(set_tag, &buckets);
    let packed = pack_buckets(&buckets);
    let sql = format!("INSERT OR IGNORE INTO {roots_tbl} (root_hash, buckets) VALUES (?1, ?2)");
    tx.execute(&sql, params![root.as_slice(), packed.as_slice()])
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed seeding empty set root"))?;
    Ok(root)
}

fn write_empty_edge_set(tx: &Transaction<'_>) -> Result<[u8; 32], DomainError> {
    let empty_bucket = hash_edge_bucket(&[]);
    let mut buckets = [[0u8; 32]; NUM_BUCKETS];
    for (idx, slot) in buckets.iter_mut().enumerate() {
        *slot = empty_bucket;
        tx.execute(
            "INSERT OR IGNORE INTO edge_buckets (bucket_hash, bucket_idx) VALUES (?1, ?2)",
            params![empty_bucket.as_slice(), idx as i64],
        )
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed seeding empty edge bucket"))?;
    }
    let root = hash_set_root("engram.v1.set.edge", &buckets);
    let packed = pack_buckets(&buckets);
    tx.execute(
        "INSERT OR IGNORE INTO edge_set_roots (root_hash, buckets) VALUES (?1, ?2)",
        params![root.as_slice(), packed.as_slice()],
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed seeding empty edge root"))?;
    Ok(root)
}

/// Loads ONLY the 32-element bucket vector for an id-set root (without walking bucket rows).
pub fn load_id_set_buckets(
    conn: &Connection,
    kind: IdSetKind,
    root_hash: &[u8; 32],
) -> Result<BucketHashes, DomainError> {
    let (roots_tbl, _, _, _, _) = kind.tables();
    let buckets_blob: Vec<u8> = conn
        .query_row(
            &format!("SELECT buckets FROM {roots_tbl} WHERE root_hash = ?1"),
            params![root_hash.as_slice()],
            |r| r.get(0),
        )
        .map_err(|e| map_sqlite_read_err(&e, "missing set root row"))?;
    unpack_buckets(&buckets_blob)
}

/// Point-checks whether one `logical_id` exists in its partitioned bucket without scanning other buckets.
pub fn lookup_id_in_set_bucket(
    conn: &Connection,
    kind: IdSetKind,
    buckets: &BucketHashes,
    logical_id: &str,
) -> Result<Option<[u8; 32]>, DomainError> {
    let (_, _, members_tbl, _, _) = kind.tables();
    let bhash = &buckets[usize::from(bucket_index(logical_id))];
    let rev: Option<Vec<u8>> = conn
        .query_row(
            &format!("SELECT rev FROM {members_tbl} WHERE bucket_hash = ?1 AND logical_id = ?2"),
            params![bhash.as_slice(), logical_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| map_sqlite_read_err(&e, "failed bucket point lookup"))?;
    rev.as_deref().map(blob_to_hash).transpose()
}

/// Loads all `(logical_id -> rev)` rows from a single bucket hash.
pub fn load_single_id_bucket(
    conn: &Connection,
    kind: IdSetKind,
    bhash: &[u8; 32],
) -> Result<BTreeMap<String, [u8; 32]>, DomainError> {
    let (_, _, members_tbl, _, _) = kind.tables();
    let mut stmt = conn
        .prepare_cached(&format!(
            "SELECT logical_id, rev FROM {members_tbl} WHERE bucket_hash = ?1"
        ))
        .map_err(|e| map_sqlite_read_err(&e, "failed preparing single bucket read"))?;
    let rows = stmt
        .query_map(params![bhash.as_slice()], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, Vec<u8>>(1)?))
        })
        .map_err(|e| map_sqlite_read_err(&e, "failed querying single bucket"))?;
    let mut map = BTreeMap::new();
    for row in rows {
        let (id, rev_bytes) =
            row.map_err(|e| map_sqlite_read_err(&e, "bucket member decode failed"))?;
        map.insert(id, blob_to_hash(&rev_bytes)?);
    }
    Ok(map)
}

/// Loads all `(logical_id -> rev)` pairs from an id-set root.
pub fn load_id_set_map(
    conn: &Connection,
    kind: IdSetKind,
    root_hash: &[u8; 32],
) -> Result<LoadedIdSet, DomainError> {
    let buckets = load_id_set_buckets(conn, kind, root_hash)?;
    let (_, _, members_tbl, _, _) = kind.tables();
    let mut unique_buckets: BTreeSet<[u8; 32]> = BTreeSet::new();
    let mut map = BTreeMap::new();
    let mut stmt = conn
        .prepare(&format!(
            "SELECT logical_id, rev FROM {members_tbl} WHERE bucket_hash = ?1"
        ))
        .map_err(|e| map_sqlite_read_err(&e, "failed preparing bucket read"))?;

    for bhash in &buckets {
        if !unique_buckets.insert(*bhash) {
            continue;
        }
        let rows = stmt
            .query_map(params![bhash.as_slice()], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, Vec<u8>>(1)?))
            })
            .map_err(|e| map_sqlite_read_err(&e, "failed querying bucket members"))?;
        for row in rows {
            let (id, rev_bytes) =
                row.map_err(|e| map_sqlite_read_err(&e, "bucket member decode failed"))?;
            map.insert(id, blob_to_hash(&rev_bytes)?);
        }
    }
    Ok((map, buckets))
}

/// Persists updated id-set root by copying ONLY buckets listed in `touched_buckets`.
pub fn persist_id_set_updates(
    tx: &Transaction<'_>,
    kind: IdSetKind,
    old_buckets: &[[u8; 32]; NUM_BUCKETS],
    new_map: &BTreeMap<String, [u8; 32]>,
    touched_buckets: &BTreeSet<u8>,
) -> Result<[u8; 32], DomainError> {
    let (roots_tbl, buckets_tbl, members_tbl, bucket_tag, set_tag) = kind.tables();
    let mut new_buckets = *old_buckets;
    for &bidx in touched_buckets {
        let members: Vec<(String, [u8; 32])> = new_map
            .iter()
            .filter(|(id, _)| bucket_index(id) == bidx)
            .map(|(id, rev)| (id.clone(), *rev))
            .collect();
        let bhash = hash_id_rev_bucket(bucket_tag, &members);
        new_buckets[usize::from(bidx)] = bhash;
        tx.execute(
            &format!(
                "INSERT OR IGNORE INTO {buckets_tbl} (bucket_hash, bucket_idx) VALUES (?1, ?2)"
            ),
            params![bhash.as_slice(), i64::from(bidx)],
        )
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed inserting bucket"))?;
        let mut ins = tx
            .prepare_cached(&format!(
                "INSERT OR IGNORE INTO {members_tbl} (bucket_hash, logical_id, rev) VALUES (?1, ?2, ?3)"
            ))
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed preparing member insert"))?;
        for (id, rev) in &members {
            ins.execute(params![bhash.as_slice(), id, rev.as_slice()])
                .map_err(|_| {
                    DomainError::new(ErrorCode::IoError, "failed inserting bucket member")
                })?;
        }
    }
    let root = hash_set_root(set_tag, &new_buckets);
    let packed = pack_buckets(&new_buckets);
    tx.execute(
        &format!("INSERT OR IGNORE INTO {roots_tbl} (root_hash, buckets) VALUES (?1, ?2)"),
        params![root.as_slice(), packed.as_slice()],
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed inserting set root"))?;
    Ok(root)
}

/// Loads all `(story, requires)` edges from an edge-set root.
pub fn load_edge_set(
    conn: &Connection,
    root_hash: &[u8; 32],
) -> Result<LoadedEdgeSet, DomainError> {
    let buckets_blob: Vec<u8> = conn
        .query_row(
            "SELECT buckets FROM edge_set_roots WHERE root_hash = ?1",
            params![root_hash.as_slice()],
            |r| r.get(0),
        )
        .map_err(|e| map_sqlite_read_err(&e, "missing edge_set_roots row"))?;
    let buckets = unpack_buckets(&buckets_blob)?;
    let mut unique = BTreeSet::new();
    let mut edges = BTreeSet::new();
    let mut stmt = conn
        .prepare("SELECT story, requires FROM edge_bucket_members WHERE bucket_hash = ?1")
        .map_err(|e| map_sqlite_read_err(&e, "failed preparing edge bucket read"))?;
    for bhash in &buckets {
        if !unique.insert(*bhash) {
            continue;
        }
        let rows = stmt
            .query_map(params![bhash.as_slice()], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })
            .map_err(|e| map_sqlite_read_err(&e, "failed reading edge bucket"))?;
        for row in rows {
            let pair = row.map_err(|e| map_sqlite_read_err(&e, "edge decode failed"))?;
            edges.insert(pair);
        }
    }
    Ok((edges, buckets))
}

/// Persists updated edge-set root by copying ONLY touched buckets.
pub fn persist_edge_set_updates(
    tx: &Transaction<'_>,
    old_buckets: &[[u8; 32]; NUM_BUCKETS],
    new_edges: &BTreeSet<(String, String)>,
    touched_buckets: &BTreeSet<u8>,
) -> Result<[u8; 32], DomainError> {
    let mut new_buckets = *old_buckets;
    for &bidx in touched_buckets {
        let members: Vec<(String, String)> = new_edges
            .iter()
            .filter(|(story, _)| bucket_index(story) == bidx)
            .cloned()
            .collect();
        let bhash = hash_edge_bucket(&members);
        new_buckets[usize::from(bidx)] = bhash;
        tx.execute(
            "INSERT OR IGNORE INTO edge_buckets (bucket_hash, bucket_idx) VALUES (?1, ?2)",
            params![bhash.as_slice(), i64::from(bidx)],
        )
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed inserting edge bucket"))?;
        let mut ins = tx
            .prepare_cached(
                "INSERT OR IGNORE INTO edge_bucket_members (bucket_hash, story, requires) VALUES (?1, ?2, ?3)",
            )
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed preparing edge insert"))?;
        for (s, r) in &members {
            ins.execute(params![bhash.as_slice(), s, r]).map_err(|_| {
                DomainError::new(ErrorCode::IoError, "failed inserting edge member")
            })?;
        }
    }
    let root = hash_set_root("engram.v1.set.edge", &new_buckets);
    let packed = pack_buckets(&new_buckets);
    tx.execute(
        "INSERT OR IGNORE INTO edge_set_roots (root_hash, buckets) VALUES (?1, ?2)",
        params![root.as_slice(), packed.as_slice()],
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed inserting edge root"))?;
    Ok(root)
}

/// Interns UTF-8 memory text once in `memory_text`, verifying exact byte equality on hash reuse.
pub fn intern_memory_text(
    tx: &Transaction<'_>,
    text: &str,
) -> Result<(i64, [u8; 32]), DomainError> {
    let text_hash = hash_memory_text(text);
    let existing: Option<(i64, String)> = tx
        .query_row(
            "SELECT text_id, text FROM memory_text WHERE text_hash = ?1",
            params![text_hash.as_slice()],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed querying memory_text"))?;
    if let Some((text_id, stored_text)) = existing {
        if stored_text != text {
            return Err(DomainError::new(
                ErrorCode::Corrupt,
                "SHA-256 text_hash collision detected in memory_text",
            ));
        }
        return Ok((text_id, text_hash));
    }
    tx.execute(
        "INSERT INTO memory_text (text_hash, text) VALUES (?1, ?2)",
        params![text_hash.as_slice(), text],
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed inserting memory_text"))?;
    Ok((tx.last_insert_rowid(), text_hash))
}

/// Inserts an immutable `memory_rev` row (`INSERT OR IGNORE`) and returns its 32-byte rev hash.
pub fn insert_memory_rev(
    tx: &Transaction<'_>,
    preimage: &MemoryRevPreimage,
    text_id: i64,
) -> Result<[u8; 32], DomainError> {
    let rev = hash_memory_rev(preimage);
    let mut sup = preimage.supersedes.clone();
    sup.sort();
    let mut con = preimage.contradicts.clone();
    con.sort();
    let sup_json = serde_json::to_string(&sup)
        .map_err(|_| DomainError::new(ErrorCode::InternalError, "links encode failed"))?;
    let con_json = serde_json::to_string(&con)
        .map_err(|_| DomainError::new(ErrorCode::InternalError, "links encode failed"))?;
    let scopes = crate::core::ledger::normalize_scope_paths(&preimage.scope_paths);
    let scopes_json = serde_json::to_string(&scopes)
        .map_err(|_| DomainError::new(ErrorCode::InternalError, "scope_paths encode failed"))?;
    let (ev_path, ev_sym, ev_blob) = match &preimage.evidence {
        Some(e) => (
            Some(e.path.as_str()),
            e.symbol.as_deref(),
            Some(e.blob.as_str()),
        ),
        None => (None, None, None),
    };
    tx.execute(
        "INSERT OR IGNORE INTO memory_rev (
            rev, logical_id, kind, text_id, story, archived, pinned, last_touch, origin,
            verification_status, evidence_path, evidence_symbol, evidence_blob,
            supersedes_json, contradicts_json, scope_paths_json
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
        params![
            rev.as_slice(),
            preimage.id,
            preimage.kind.as_str(),
            text_id,
            preimage.story,
            i64::from(preimage.archived),
            i64::from(preimage.pinned),
            preimage.last_touch,
            preimage.origin,
            preimage.verification_status.as_str(),
            ev_path,
            ev_sym,
            ev_blob,
            sup_json,
            con_json,
            scopes_json,
        ],
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed inserting memory_rev"))?;
    Ok(rev)
}

/// Inserts an immutable `ticket_rev` row (`INSERT OR IGNORE`) and returns its 32-byte rev hash.
pub fn insert_ticket_rev(
    tx: &Transaction<'_>,
    rec: &TicketRecord,
) -> Result<[u8; 32], DomainError> {
    let rev = hash_ticket_rev(&TicketRevPreimage {
        id: rec.id.clone(),
        kind: rec.kind,
        epic: rec.epic.clone(),
        title: rec.title.clone(),
        priority: rec.priority,
        owner: rec.owner.clone(),
        acceptance: rec.acceptance.clone(),
        status: rec.status,
    });
    tx.execute(
        "INSERT OR IGNORE INTO ticket_rev (
            rev, logical_id, kind, epic, title, priority, owner, acceptance, status
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            rev.as_slice(),
            rec.id,
            rec.kind.as_str(),
            rec.epic,
            rec.title,
            rec.priority.map(i64::from),
            rec.owner,
            rec.acceptance,
            rec.status.map(StoryStatus::as_str),
        ],
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed inserting ticket_rev"))?;
    Ok(rev)
}

/// Loads one `StoredMemoryRev` by its 32-byte rev hash.
pub fn load_memory_rev(conn: &Connection, rev: &[u8; 32]) -> Result<StoredMemoryRev, DomainError> {
    conn.query_row(
        "SELECT m.rev, m.logical_id, m.kind, m.text_id, t.text_hash, t.text, m.story, m.archived,
                m.pinned, m.last_touch, m.origin, m.verification_status, m.evidence_path,
                m.evidence_symbol, m.evidence_blob, m.supersedes_json, m.contradicts_json,
                m.scope_paths_json
         FROM memory_rev m JOIN memory_text t ON t.text_id = m.text_id
         WHERE m.rev = ?1",
        params![rev.as_slice()],
        |r| {
            Ok((
                r.get::<_, Vec<u8>>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3)?,
                r.get::<_, Vec<u8>>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, Option<String>>(6)?,
                r.get::<_, i64>(7)?,
                r.get::<_, i64>(8)?,
                r.get::<_, i64>(9)?,
                r.get::<_, String>(10)?,
                r.get::<_, String>(11)?,
                r.get::<_, Option<String>>(12)?,
                r.get::<_, Option<String>>(13)?,
                r.get::<_, Option<String>>(14)?,
                r.get::<_, String>(15)?,
                r.get::<_, String>(16)?,
                r.get::<_, String>(17)?,
            ))
        },
    )
    .map_err(|e| map_sqlite_read_err(&e, "missing memory_rev row"))
    .and_then(|row| {
        let rev_h = blob_to_hash(&row.0)?;
        let text_h = blob_to_hash(&row.4)?;
        let kind = MemoryKind::parse_str(&row.2)?;
        let verification_status = VerificationStatus::parse_str(&row.11)?;
        let evidence = match (row.12, row.14) {
            (Some(path), Some(blob)) => Some(EvidenceRef {
                path,
                symbol: row.13,
                blob,
            }),
            _ => None,
        };
        let supersedes: Vec<String> = serde_json::from_str(&row.15)
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "corrupt supersedes_json"))?;
        let contradicts: Vec<String> = serde_json::from_str(&row.16)
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "corrupt contradicts_json"))?;
        let scope_paths: Vec<String> = serde_json::from_str(&row.17)
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "corrupt scope_paths_json"))?;
        Ok(StoredMemoryRev {
            rev: rev_h,
            id: row.1,
            kind,
            text_id: row.3,
            text_hash: text_h,
            text: row.5,
            story: row.6,
            archived: row.7 != 0,
            pinned: row.8 != 0,
            last_touch: row.9,
            origin: row.10,
            verification_status,
            evidence,
            supersedes,
            contradicts,
            scope_paths,
        })
    })
}

/// Loads one `StoredTicketRev` by its 32-byte rev hash.
pub fn load_ticket_rev(conn: &Connection, rev: &[u8; 32]) -> Result<StoredTicketRev, DomainError> {
    conn.query_row(
        "SELECT rev, logical_id, kind, epic, title, priority, owner, acceptance, status
         FROM ticket_rev WHERE rev = ?1",
        params![rev.as_slice()],
        |r| {
            Ok((
                r.get::<_, Vec<u8>>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, Option<i64>>(5)?,
                r.get::<_, Option<String>>(6)?,
                r.get::<_, Option<String>>(7)?,
                r.get::<_, Option<String>>(8)?,
            ))
        },
    )
    .map_err(|e| map_sqlite_read_err(&e, "missing ticket_rev row"))
    .and_then(|row| {
        let rev_h = blob_to_hash(&row.0)?;
        let kind = TicketKind::parse_str(&row.2)?;
        let status = row.8.as_deref().map(StoryStatus::parse_str).transpose()?;
        let priority = match row.5 {
            None => None,
            Some(p) if (0..=3).contains(&p) => u8::try_from(p).ok(),
            Some(_) => {
                return Err(DomainError::new(
                    ErrorCode::Corrupt,
                    "ticket_rev priority out of valid 0..=3 range",
                ));
            }
        };
        Ok(StoredTicketRev {
            rev: rev_h,
            record: TicketRecord {
                id: row.1,
                kind,
                epic: row.3,
                title: row.4,
                priority,
                owner: row.6,
                acceptance: row.7,
                status,
            },
        })
    })
}
