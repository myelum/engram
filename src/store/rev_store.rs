//! Immutable `memory_text`, `memory_rev` and `ticket_rev` rows: text interning, revision
//! insertion and hydration by revision hash.

use rusqlite::{Connection, OptionalExtension, Row, Transaction, params};
use serde::{Deserialize, Serialize, de::DeserializeOwned};

use crate::contract::{
    DomainError, ErrorCode, EvidenceRef, MemoryKind, OutcomeCounts, Predicate, StoryStatus,
    TicketKind, VerificationStatus, validate_stored_evidence,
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
    pub title: Option<String>,
    pub extra_evidence: Vec<EvidenceRef>,
    pub draft: bool,
    pub expires_at: Option<i64>,
    pub session: Option<String>,
    pub outcomes: OutcomeCounts,
    pub predicate: Option<Predicate>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EvidenceSpanJson {
    #[serde(skip_serializing_if = "Option::is_none")]
    first_line: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_line: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    span_hash: Option<String>,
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

fn encode_json<T: Serialize>(value: &T, label: &str) -> Result<String, DomainError> {
    serde_json::to_string(value)
        .map_err(|_| DomainError::new(ErrorCode::InternalError, format!("{label} encode failed")))
}

fn decode_json<T: DeserializeOwned>(raw: &str, col: &str) -> Result<T, DomainError> {
    serde_json::from_str(raw)
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, format!("corrupt {col}")))
}

/// A stored value that breaks the integrity rules is corruption, not bad input.
fn require_stored(rule: Result<(), DomainError>, col: &str) -> Result<(), DomainError> {
    rule.map_err(|_| DomainError::new(ErrorCode::Corrupt, format!("corrupt {col}")))
}

fn decode_extra_evidence(raw: &str) -> Result<Vec<EvidenceRef>, DomainError> {
    let extra: Vec<EvidenceRef> = decode_json(raw, "extra_evidence_json")?;
    for ev in &extra {
        require_stored(validate_stored_evidence(ev), "extra_evidence_json")?;
    }
    Ok(extra)
}

fn decode_predicate(raw: &str) -> Result<Predicate, DomainError> {
    let predicate: Predicate = decode_json(raw, "predicate_json")?;
    require_stored(predicate.validate_stored(), "predicate_json")?;
    Ok(predicate)
}

fn encode_evidence_span(evidence: Option<&EvidenceRef>) -> Result<Option<String>, DomainError> {
    let Some(ev) = evidence else {
        return Ok(None);
    };
    if ev.first_line.is_none() && ev.last_line.is_none() && ev.span_hash.is_none() {
        return Ok(None);
    }
    encode_json(
        &EvidenceSpanJson {
            first_line: ev.first_line,
            last_line: ev.last_line,
            span_hash: ev.span_hash.clone(),
        },
        "evidence_span",
    )
    .map(Some)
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
    let sup_json = encode_json(&sup, "links")?;
    let con_json = encode_json(&con, "links")?;
    let scopes_json = encode_json(
        &crate::core::ledger::normalize_scope_paths(&preimage.scope_paths),
        "scope_paths",
    )?;
    let ev_span_json = encode_evidence_span(preimage.evidence.as_ref())?;
    let extra_ev_json = encode_json(&preimage.extra_evidence, "extra_evidence")?;
    let outcomes_json = (!preimage.outcomes.is_zero())
        .then(|| encode_json(&preimage.outcomes, "outcomes"))
        .transpose()?;
    let predicate_json = preimage
        .predicate
        .as_ref()
        .map(|p| encode_json(p, "predicate"))
        .transpose()?;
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
            supersedes_json, contradicts_json, scope_paths_json,
            title, evidence_span_json, extra_evidence_json, draft, expires_at, session,
            outcomes_json, predicate_json
        ) VALUES (
            ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16,
            ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24
        )",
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
            preimage.title,
            ev_span_json,
            extra_ev_json,
            i64::from(preimage.draft),
            preimage.expires_at,
            preimage.session,
            outcomes_json,
            predicate_json,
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
                m.scope_paths_json, m.title, m.evidence_span_json, m.extra_evidence_json,
                m.draft, m.expires_at, m.session, m.outcomes_json, m.predicate_json
         FROM memory_rev m JOIN memory_text t ON t.text_id = m.text_id
         WHERE m.rev = ?1",
        params![rev.as_slice()],
        decode_memory_rev_row,
    )
    .map_err(|e| map_sqlite_read_err(&e, "missing memory_rev row"))?
}

fn decode_evidence(
    path: Option<String>,
    symbol: Option<String>,
    blob: Option<String>,
    span_raw: Option<&str>,
) -> Result<Option<EvidenceRef>, DomainError> {
    let span = span_raw
        .map(|s| decode_json::<EvidenceSpanJson>(s, "evidence_span_json"))
        .transpose()?;
    match (path, blob) {
        (Some(path), Some(blob)) => {
            let ev = EvidenceRef {
                path,
                symbol,
                blob,
                first_line: span.as_ref().and_then(|s| s.first_line),
                last_line: span.as_ref().and_then(|s| s.last_line),
                span_hash: span.and_then(|s| s.span_hash),
            };
            require_stored(validate_stored_evidence(&ev), "evidence")?;
            Ok(Some(ev))
        }
        _ if span.is_some() => Err(DomainError::new(
            ErrorCode::Corrupt,
            "evidence_span_json present without evidence",
        )),
        _ => Ok(None),
    }
}

fn decode_memory_rev_row(r: &Row<'_>) -> rusqlite::Result<Result<StoredMemoryRev, DomainError>> {
    let rev_raw: Vec<u8> = r.get(0)?;
    let id: String = r.get(1)?;
    let kind_raw: String = r.get(2)?;
    let text_id: i64 = r.get(3)?;
    let text_hash_raw: Vec<u8> = r.get(4)?;
    let text: String = r.get(5)?;
    let story: Option<String> = r.get(6)?;
    let archived: i64 = r.get(7)?;
    let pinned: i64 = r.get(8)?;
    let last_touch: i64 = r.get(9)?;
    let origin: String = r.get(10)?;
    let ver_raw: String = r.get(11)?;
    let ev_path: Option<String> = r.get(12)?;
    let ev_sym: Option<String> = r.get(13)?;
    let ev_blob: Option<String> = r.get(14)?;
    let sup_raw: String = r.get(15)?;
    let con_raw: String = r.get(16)?;
    let scopes_raw: String = r.get(17)?;
    let title: Option<String> = r.get(18)?;
    let span_raw: Option<String> = r.get(19)?;
    let extra_raw: String = r.get(20)?;
    let draft: i64 = r.get(21)?;
    let expires_at: Option<i64> = r.get(22)?;
    let session: Option<String> = r.get(23)?;
    let outcomes_raw: Option<String> = r.get(24)?;
    let pred_raw: Option<String> = r.get(25)?;

    Ok((|| {
        Ok(StoredMemoryRev {
            rev: blob_to_hash(&rev_raw)?,
            id,
            kind: MemoryKind::parse_str(&kind_raw)?,
            text_id,
            text_hash: blob_to_hash(&text_hash_raw)?,
            text,
            story,
            archived: archived != 0,
            pinned: pinned != 0,
            last_touch,
            origin,
            verification_status: VerificationStatus::parse_str(&ver_raw)?,
            evidence: decode_evidence(ev_path, ev_sym, ev_blob, span_raw.as_deref())?,
            supersedes: decode_json(&sup_raw, "supersedes_json")?,
            contradicts: decode_json(&con_raw, "contradicts_json")?,
            scope_paths: decode_json(&scopes_raw, "scope_paths_json")?,
            title,
            extra_evidence: decode_extra_evidence(&extra_raw)?,
            draft: draft != 0,
            expires_at,
            session,
            outcomes: outcomes_raw
                .as_deref()
                .map(|s| decode_json::<OutcomeCounts>(s, "outcomes_json"))
                .transpose()?
                .unwrap_or_default(),
            predicate: pred_raw.as_deref().map(decode_predicate).transpose()?,
        })
    })())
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
