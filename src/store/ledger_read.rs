//! Snapshot-pure `memory_search` and `decay` reads, snapshot lookup, and shared bounded
//! keyset-paginated list packing.

use std::collections::BTreeSet;

use rusqlite::{Connection, TransactionBehavior, params};
use sha2::{Digest, Sha256};

use crate::contract::{
    CursorPayload, DecayArgs, DecayData, DecayItem, DomainError, EffectiveBudget,
    EnvelopeMeasurement, EnvelopeOk, ErrorCode, ErrorDetails, MemoryKind, MemorySearchArgs,
    MemorySearchData, MemorySearchItem, MemorySetStatus, WIRE_VERSION, decode_cursor,
    encode_cursor, encode_envelope_with_lf, fits, format_utc_timestamp, parse_utc_timestamp,
    validate_limit,
};
use crate::core::heat::{compute_heat, floor_to_minute_secs};
use crate::store::ledger::{
    LedgerStore, SnapshotHeader, decode_hex_hash, load_head_snapshot_tx, load_snapshot_by_hash_tx,
};
pub use crate::store::ledger_boot::load_blocked_stories;
use crate::store::ledger_sets::{IdSetKind, StoredMemoryRev, load_id_set_map, load_memory_rev};

impl LedgerStore {
    /// Snapshot-pure FTS5 `memory_search` (`ARCHITECTURE.md:88`).
    pub fn memory_search(
        &mut self,
        args: &MemorySearchArgs,
        budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        let limit = validate_limit(args.limit)?;
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Deferred)
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed starting search tx"))?;
        let snap = resolve_snapshot_tx(&tx, args.snapshot.as_deref())?;
        let snap_hex = hex::encode(snap.hash);
        let filter_hash = digest_filter(&[
            &args.query,
            args.kind.map_or("", MemoryKind::as_str),
            args.story.as_deref().unwrap_or(""),
            args.path.as_deref().unwrap_or(""),
            if args.status == MemorySetStatus::Active {
                "active"
            } else {
                "archived"
            },
        ]);

        let after_key = validate_cursor_if_present(
            args.cursor.as_deref(),
            "memory_search",
            &filter_hash,
            Some(&snap_hex),
            None,
        )?;

        let pairs = rank_memory_search_matches(&tx, &snap, args, after_key.as_deref())?;
        pack_paged_list(
            pairs,
            limit,
            budget,
            |key| CursorPayload {
                v: 1,
                op: "memory_search".to_owned(),
                filter_hash: filter_hash.clone(),
                snapshot: Some(snap_hex.clone()),
                as_of: None,
                incarnation: None,
                generation: None,
                epoch: None,
                key: key.to_owned(),
            },
            |items, next_cursor| MemorySearchData {
                snapshot: snap_hex.clone(),
                items,
                next_cursor,
            },
        )
    }

    /// Snapshot-pure `decay` ranking explanation (`ARCHITECTURE.md:40`).
    pub fn decay(
        &mut self,
        args: &DecayArgs,
        now_secs: i64,
        budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        let limit = validate_limit(args.limit)?;
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Deferred)
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed starting decay read tx"))?;
        let snap = resolve_snapshot_tx(&tx, args.snapshot.as_deref())?;
        let snap_hex = hex::encode(snap.hash);
        let as_of_secs = match &args.as_of {
            Some(s) => parse_utc_timestamp(s, "asOf")?,
            None => floor_to_minute_secs(now_secs),
        };
        let filter_hash = digest_filter(&[args.kind.map_or("", MemoryKind::as_str)]);
        let after_key = validate_cursor_if_present(
            args.cursor.as_deref(),
            "decay",
            &filter_hash,
            Some(&snap_hex),
            Some(as_of_secs),
        )?;

        let pairs = rank_decay_rows(&tx, &snap, args.kind, as_of_secs, after_key.as_deref())?;
        let as_of_str = format_utc_timestamp(as_of_secs);
        pack_paged_list(
            pairs,
            limit,
            budget,
            |key| CursorPayload {
                v: 1,
                op: "decay".to_owned(),
                filter_hash: filter_hash.clone(),
                snapshot: Some(snap_hex.clone()),
                as_of: Some(as_of_secs),
                incarnation: None,
                generation: None,
                epoch: None,
                key: key.to_owned(),
            },
            |items, next_cursor| DecayData {
                snapshot: snap_hex.clone(),
                as_of: as_of_str.clone(),
                items,
                next_cursor,
            },
        )
    }
}

fn rank_memory_search_matches(
    conn: &Connection,
    snap: &SnapshotHeader,
    args: &MemorySearchArgs,
    after_key: Option<&str>,
) -> Result<Vec<(String, MemorySearchItem)>, DomainError> {
    let (set_kind, set_root) = match args.status {
        MemorySetStatus::Active => (IdSetKind::ActiveMemory, &snap.active_memory_set),
        MemorySetStatus::Archived => (IdSetKind::ArchivedMemory, &snap.archived_memory_set),
    };
    let (mem_map, _) = load_id_set_map(conn, set_kind, set_root)?;
    let query_tokens = unicode61_tokens(&args.query);
    let matching_text_ids = query_memory_fts_text_ids(conn, &query_tokens)?;
    let phrase_text_ids = query_memory_fts_phrase_ids(conn, &query_tokens)?;

    let mut ranked: Vec<(u8, i64, String, MemorySearchItem)> = Vec::new();
    for rev in mem_map.values() {
        let m = load_memory_rev(conn, rev)?;
        if !matching_text_ids.contains(&m.text_id) || !memory_matches_filters(&m, args) {
            continue;
        }
        let phrase_flag = u8::from(phrase_text_ids.contains(&m.text_id));
        let sort_key = format!(
            "{}:{:020}:{}",
            1 - phrase_flag,
            desc_i64_sort_key(m.last_touch),
            m.id
        );
        if after_key.is_some_and(|ak| sort_key.as_str() <= ak) {
            continue;
        }
        ranked.push((
            phrase_flag,
            m.last_touch,
            sort_key,
            MemorySearchItem {
                id: m.id,
                rev: hex::encode(m.rev),
                kind: m.kind,
                text: m.text,
                story: m.story,
                verification_status: m.verification_status,
            },
        ));
    }
    ranked.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| b.1.cmp(&a.1))
            .then_with(|| a.3.id.as_bytes().cmp(b.3.id.as_bytes()))
    });
    Ok(ranked
        .into_iter()
        .map(|(_, _, key, item)| (key, item))
        .collect())
}

fn desc_i64_sort_key(ts: i64) -> u64 {
    u64::MAX - (ts.cast_unsigned() ^ (1u64 << 63))
}

fn rank_decay_rows(
    conn: &Connection,
    snap: &SnapshotHeader,
    kind_filter: Option<MemoryKind>,
    as_of_secs: i64,
    after_key: Option<&str>,
) -> Result<Vec<(String, DecayItem)>, DomainError> {
    let (active_map, _) = load_id_set_map(conn, IdSetKind::ActiveMemory, &snap.active_memory_set)?;
    let mut rows: Vec<(bool, u16, i64, String, DecayItem)> = Vec::new();
    for rev in active_map.values() {
        let m = load_memory_rev(conn, rev)?;
        if kind_filter.is_some_and(|k| m.kind != k) {
            continue;
        }
        let heat = compute_heat(m.kind, m.pinned, m.last_touch, as_of_secs);
        let sort_key = format!(
            "{}:{:04}:{:020}:{}",
            u8::from(!m.pinned),
            1000u16.saturating_sub(heat),
            desc_i64_sort_key(m.last_touch),
            m.id
        );
        if after_key.is_some_and(|ak| sort_key.as_str() <= ak) {
            continue;
        }
        rows.push((
            m.pinned,
            heat,
            m.last_touch,
            sort_key,
            DecayItem {
                id: m.id,
                kind: m.kind,
                last_touch: format_utc_timestamp(m.last_touch),
                heat,
                pinned: m.pinned,
            },
        ));
    }
    rows.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| b.1.cmp(&a.1))
            .then_with(|| b.2.cmp(&a.2))
            .then_with(|| a.4.id.as_bytes().cmp(b.4.id.as_bytes()))
    });
    Ok(rows
        .into_iter()
        .map(|(_, _, _, k, item)| (k, item))
        .collect())
}

/// Resolves an optional hex snapshot reference (defaulting to HEAD).
pub fn resolve_snapshot_tx(
    conn: &Connection,
    snapshot_hex: Option<&str>,
) -> Result<SnapshotHeader, DomainError> {
    match snapshot_hex {
        None => load_head_snapshot_tx(conn),
        Some(hex_str) => {
            let hash = decode_hex_hash(hex_str)?;
            load_snapshot_by_hash_tx(conn, &hash)?
                .ok_or_else(|| DomainError::new(ErrorCode::NotFound, "snapshot not found"))
        }
    }
}

fn memory_matches_filters(m: &StoredMemoryRev, args: &MemorySearchArgs) -> bool {
    if args.kind.is_some_and(|k| m.kind != k) {
        return false;
    }
    if args
        .story
        .as_deref()
        .is_some_and(|st| m.story.as_deref() != Some(st))
    {
        return false;
    }
    if args
        .path
        .as_deref()
        .is_some_and(|p| m.evidence.as_ref().map(|e| e.path.as_str()) != Some(p))
    {
        return false;
    }
    true
}

fn unicode61_tokens(input: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut cur = String::new();
    for ch in input.chars() {
        if ch.is_alphanumeric() {
            for lc in ch.to_lowercase() {
                cur.push(lc);
            }
        } else if !cur.is_empty() {
            tokens.push(std::mem::take(&mut cur));
        }
    }
    if !cur.is_empty() {
        tokens.push(cur);
    }
    tokens
}

fn query_memory_fts_phrase_ids(
    conn: &Connection,
    tokens: &[String],
) -> Result<BTreeSet<i64>, DomainError> {
    if tokens.is_empty() {
        return Ok(BTreeSet::new());
    }
    let escaped: Vec<String> = tokens.iter().map(|t| t.replace('"', "\"\"")).collect();
    let phrase_expr = format!("\"{}\"", escaped.join(" "));
    let mut stmt = conn
        .prepare("SELECT rowid FROM memory_fts WHERE memory_fts MATCH ?1")
        .map_err(|e| crate::store::map_sqlite_read_err(&e, "memory_fts phrase prepare failed"))?;
    let rows = stmt
        .query_map(params![phrase_expr], |r| r.get::<_, i64>(0))
        .map_err(|e| crate::store::map_sqlite_read_err(&e, "memory_fts phrase query failed"))?;
    let mut ids = BTreeSet::new();
    for row in rows {
        ids.insert(row.map_err(|e| crate::store::map_sqlite_read_err(&e, "fts phrase decode"))?);
    }
    Ok(ids)
}

fn query_memory_fts_text_ids(
    conn: &Connection,
    tokens: &[String],
) -> Result<BTreeSet<i64>, DomainError> {
    if tokens.is_empty() {
        return Ok(BTreeSet::new());
    }
    let fts_expr: String = tokens
        .iter()
        .map(|t| format!("\"{}\"", t.replace('"', "\"\"")))
        .collect::<Vec<_>>()
        .join(" ");
    let mut stmt = conn
        .prepare("SELECT rowid FROM memory_fts WHERE memory_fts MATCH ?1")
        .map_err(|e| crate::store::map_sqlite_read_err(&e, "memory_fts prepare failed"))?;
    let rows = stmt
        .query_map(params![fts_expr], |r| r.get::<_, i64>(0))
        .map_err(|e| crate::store::map_sqlite_read_err(&e, "memory_fts query failed"))?;
    let mut ids = BTreeSet::new();
    for row in rows {
        ids.insert(row.map_err(|e| crate::store::map_sqlite_read_err(&e, "fts rowid decode"))?);
    }
    Ok(ids)
}

/// Computes a short deterministic filter digest for cursor binding.
#[must_use]
pub fn digest_filter(parts: &[&str]) -> String {
    let mut h = Sha256::new();
    for p in parts {
        h.update(p.as_bytes());
        h.update([0u8]);
    }
    hex::encode(h.finalize())[..16].to_owned()
}

/// Validates an optional opaque cursor against expected operation, filters, snapshot, and time.
pub fn validate_cursor_if_present(
    cursor: Option<&str>,
    expected_op: &str,
    expected_filter: &str,
    expected_snapshot: Option<&str>,
    expected_as_of: Option<i64>,
) -> Result<Option<String>, DomainError> {
    let Some(tok) = cursor else {
        return Ok(None);
    };
    let parsed = decode_cursor(tok)
        .map_err(|_| DomainError::new(ErrorCode::StaleCursor, "malformed or invalid cursor"))?;
    if parsed.op != expected_op
        || parsed.filter_hash != expected_filter
        || parsed.snapshot.as_deref() != expected_snapshot
        || parsed.as_of != expected_as_of
    {
        return Err(DomainError::new(
            ErrorCode::StaleCursor,
            "cursor does not match operation, filters, snapshot, or timestamp",
        ));
    }
    Ok(Some(parsed.key))
}

/// Packs a paginated list envelope strictly within `budget`, producing an opaque keyset cursor
/// Packs a bounded keyset-paginated list envelope, honoring exact full-envelope token/byte ceilings
/// and advancing cursor over delivered or trailing examined keys; returns `BudgetTooSmall` if even
/// 1 item cannot fit on an empty page.
pub fn pack_paged_list<T, D, FC, FD>(
    candidates: Vec<(String, T)>,
    limit: usize,
    budget: EffectiveBudget,
    make_cursor: FC,
    make_data: FD,
) -> Result<String, DomainError>
where
    T: Clone + serde::Serialize,
    D: serde::Serialize,
    FC: Fn(&str) -> CursorPayload,
    FD: Fn(Vec<T>, Option<String>) -> D,
{
    pack_paged_list_with_tail(candidates, limit, None, budget, make_cursor, make_data)
}

/// Variant of `pack_paged_list` that accepts an optional `trailing_cursor_key` for windows where
/// unexamined candidates remain beyond `candidates` (including when all examined items were skipped).
pub fn pack_paged_list_with_tail<T, D, FC, FD>(
    mut candidates: Vec<(String, T)>,
    limit: usize,
    trailing_cursor_key: Option<String>,
    budget: EffectiveBudget,
    make_cursor: FC,
    make_data: FD,
) -> Result<String, DomainError>
where
    T: Clone + serde::Serialize,
    D: serde::Serialize,
    FC: Fn(&str) -> CursorPayload,
    FD: Fn(Vec<T>, Option<String>) -> D,
{
    let more_beyond_limit = candidates.len() > limit;
    if candidates.len() > limit {
        candidates.truncate(limit);
    }
    if candidates.is_empty() {
        return encode_empty_paged_envelope(
            trailing_cursor_key.as_deref(),
            budget,
            make_cursor,
            make_data,
        );
    }

    let total = candidates.len();
    let take_max = byte_viable_take_max(&candidates, budget.bytes, &make_cursor, &make_data)?;
    for take in (1..=take_max).rev() {
        let clipped_by_budget = take < total;
        let has_more = more_beyond_limit || clipped_by_budget || trailing_cursor_key.is_some();
        let next_cursor =
            if has_more {
                let cursor_key = if clipped_by_budget || more_beyond_limit {
                    candidates[take - 1].0.as_str()
                } else {
                    trailing_cursor_key
                        .as_deref()
                        .unwrap_or(candidates[take - 1].0.as_str())
                };
                Some(encode_cursor(&make_cursor(cursor_key)).map_err(|_| {
                    DomainError::new(ErrorCode::InternalError, "cursor encode failed")
                })?)
            } else {
                None
            };
        let items: Vec<T> = candidates[..take].iter().map(|(_, v)| v.clone()).collect();
        let env = EnvelopeOk {
            v: WIRE_VERSION,
            ok: true,
            data: make_data(items, next_cursor),
            truncated: has_more,
        };
        let (encoded, meas) = encode_envelope_with_lf(&env)
            .map_err(|_| DomainError::new(ErrorCode::InternalError, "list encode failed"))?;
        if fits(meas, budget) {
            return Ok(encoded);
        }
    }

    let single_has_more = more_beyond_limit || total > 1 || trailing_cursor_key.is_some();
    let meas = measure_single_item(&candidates, single_has_more, &make_cursor, &make_data)?;
    Err(DomainError::new(
        ErrorCode::BudgetTooSmall,
        "next item exceeds requested budget",
    )
    .with_details(ErrorDetails {
        needed_tokens: Some(meas.tokens),
        needed_bytes: Some(meas.bytes),
        ..ErrorDetails::default()
    }))
}

/// Measures the first item alone (with its cursor when more rows remain) for exact retry hints.
fn measure_single_item<T, D, FC, FD>(
    candidates: &[(String, T)],
    has_more: bool,
    make_cursor: &FC,
    make_data: &FD,
) -> Result<EnvelopeMeasurement, DomainError>
where
    T: Clone + serde::Serialize,
    D: serde::Serialize,
    FC: Fn(&str) -> CursorPayload,
    FD: Fn(Vec<T>, Option<String>) -> D,
{
    let single_cursor = if has_more {
        encode_cursor(&make_cursor(&candidates[0].0)).ok()
    } else {
        None
    };
    let single_env = EnvelopeOk {
        v: WIRE_VERSION,
        ok: true,
        data: make_data(vec![candidates[0].1.clone()], single_cursor),
        truncated: has_more,
    };
    let (_, meas) = encode_envelope_with_lf(&single_env)
        .map_err(|_| DomainError::new(ErrorCode::InternalError, "list encode failed"))?;
    Ok(meas)
}

/// Precomputes each item's serialized byte length once and returns the largest prefix length
/// whose worst-case envelope bytes can fit `budget_bytes`, so byte-impossible page sizes are
/// pruned without cloning or retokenizing shrinking full pages. The bound charges the empty-item
/// envelope with the longest real cursor plus cumulative item bytes and separators.
fn byte_viable_take_max<T, D, FC, FD>(
    candidates: &[(String, T)],
    budget_bytes: usize,
    make_cursor: &FC,
    make_data: &FD,
) -> Result<usize, DomainError>
where
    T: serde::Serialize,
    D: serde::Serialize,
    FC: Fn(&str) -> CursorPayload,
    FD: Fn(Vec<T>, Option<String>) -> D,
{
    let mut overhead_bytes = 0usize;
    for (key, _) in candidates {
        let cursor = encode_cursor(&make_cursor(key))
            .map_err(|_| DomainError::new(ErrorCode::InternalError, "cursor encode failed"))?;
        let env = EnvelopeOk {
            v: WIRE_VERSION,
            ok: true,
            data: make_data(Vec::new(), Some(cursor)),
            truncated: true,
        };
        let (_, meas) = encode_envelope_with_lf(&env)
            .map_err(|_| DomainError::new(ErrorCode::InternalError, "list encode failed"))?;
        overhead_bytes = overhead_bytes.max(meas.bytes);
    }
    let mut take_max = 0usize;
    let mut cum_bytes = 0usize;
    for (idx, (_, item)) in candidates.iter().enumerate() {
        let item_bytes = serde_json::to_string(item)
            .map_err(|_| DomainError::new(ErrorCode::InternalError, "list item encode failed"))?
            .len();
        // +1 covers the comma separator (over-charges the first item by one byte, never under).
        cum_bytes = cum_bytes.saturating_add(item_bytes).saturating_add(1);
        if overhead_bytes.saturating_add(cum_bytes) > budget_bytes {
            break;
        }
        take_max = idx + 1;
    }
    Ok(take_max)
}

fn encode_empty_paged_envelope<T, D, FC, FD>(
    trailing_key: Option<&str>,
    budget: EffectiveBudget,
    make_cursor: FC,
    make_data: FD,
) -> Result<String, DomainError>
where
    D: serde::Serialize,
    FC: Fn(&str) -> CursorPayload,
    FD: Fn(Vec<T>, Option<String>) -> D,
{
    let next_cursor = trailing_key
        .map(|k| {
            encode_cursor(&make_cursor(k))
                .map_err(|_| DomainError::new(ErrorCode::InternalError, "cursor encode failed"))
        })
        .transpose()?;
    let env = EnvelopeOk {
        v: WIRE_VERSION,
        ok: true,
        data: make_data(Vec::new(), next_cursor.clone()),
        truncated: next_cursor.is_some(),
    };
    let (encoded, meas) = encode_envelope_with_lf(&env)
        .map_err(|_| DomainError::new(ErrorCode::InternalError, "list encode failed"))?;
    if !fits(meas, budget) {
        return Err(
            DomainError::new(ErrorCode::BudgetTooSmall, "empty response exceeds budget")
                .with_details(ErrorDetails {
                    needed_tokens: Some(meas.tokens),
                    needed_bytes: Some(meas.bytes),
                    ..ErrorDetails::default()
                }),
        );
    }
    Ok(encoded)
}
