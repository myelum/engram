//! Immutable `memory_text`, `memory_rev` and `ticket_rev` rows: text interning, revision
//! insertion and hydration by revision hash.

use rusqlite::{Connection, OptionalExtension, Transaction, params};

use crate::contract::{
    DomainError, ErrorCode, EvidenceRef, MemoryKind, StoryStatus, TicketKind, VerificationStatus,
};
use crate::core::ledger::{
    MemoryRevPreimage, TicketRevPreimage, hash_memory_rev, hash_memory_text, hash_ticket_rev,
};
use crate::core::tickets::TicketRecord;
use crate::store::ledger_sets::blob_to_hash;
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
                first_line: None,
                last_line: None,
                span_hash: None,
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
