//! Snapshot-pure ledger read operations (`boot`, `memory_search`, `decay`, `ready`)
//! and shared bounded keyset-paginated list packing.

use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{Connection, TransactionBehavior, params};
use sha2::{Digest, Sha256};

use crate::contract::{
    BootArgs, BootFocus, BootReadyItem, CursorPayload, DecayArgs, DecayData, DecayItem,
    DomainError, EffectiveBudget, EnvelopeOk, ErrorCode, ErrorDetails, MemoryKind,
    MemorySearchArgs, MemorySearchData, MemorySearchItem, MemorySetStatus, ReadyArgs, ReadyData,
    ReadyItem, TicketKind, WIRE_VERSION, decode_cursor, encode_cursor, encode_envelope_with_lf,
    fits, format_utc_timestamp, parse_utc_timestamp, validate_limit,
};
use crate::core::heat::{
    BootCandidate, BootPackInput, BootScope, compute_heat, floor_to_minute_secs, pack_boot_envelope,
};
use crate::core::tickets::{
    MAX_EXPLANATION_NODES_PER_PAGE, TicketRecord, expand_neighbors_bfs, select_ready_stories,
};
use crate::store::ledger::{
    LedgerStore, SnapshotHeader, decode_hex_hash, load_head_snapshot_tx, load_snapshot_by_hash_tx,
};
use crate::store::ledger_sets::{
    IdSetKind, StoredMemoryRev, load_edge_set, load_id_set_map, load_memory_rev, load_ticket_rev,
};

impl LedgerStore {
    /// Deterministic snapshot-pure `boot` read in one deferred transaction (`ARCHITECTURE.md:144-146`).
    pub fn boot(
        &mut self,
        args: &BootArgs,
        now_secs: i64,
        budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Deferred)
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed starting boot read tx"))?;
        let snap = resolve_snapshot_tx(&tx, args.snapshot.as_deref())?;
        let as_of_secs = match &args.as_of {
            Some(s) => parse_utc_timestamp(s, "asOf")?,
            None => floor_to_minute_secs(now_secs),
        };
        let (active_map, _) =
            load_id_set_map(&tx, IdSetKind::ActiveMemory, &snap.active_memory_set)?;
        let (ticket_map, _) = load_id_set_map(&tx, IdSetKind::Ticket, &snap.ticket_set)?;
        let blocked = load_blocked_stories(&tx, &snap.ticket_set, &snap.edge_set)?;

        let mut tickets = BTreeMap::new();
        for (id, rev) in &ticket_map {
            tickets.insert(id.clone(), load_ticket_rev(&tx, rev)?.record);
        }

        let (scope, focus, ready_epic_filter) = resolve_boot_scope(args, &tickets)?;
        let ready_story = select_ready_stories(&tickets, &blocked, ready_epic_filter.as_deref())
            .into_iter()
            .next()
            .and_then(|t| {
                Some(BootReadyItem {
                    id: t.id.clone(),
                    title: t.title.clone(),
                    epic: t.epic.clone()?,
                    priority: t.priority.unwrap_or(0),
                })
            });

        let mut active_memories = Vec::with_capacity(active_map.len());
        for rev in active_map.values() {
            let m = load_memory_rev(&tx, rev)?;
            active_memories.push(BootCandidate {
                id: m.id,
                kind: m.kind,
                text: m.text,
                pinned: m.pinned,
                last_touch: m.last_touch,
                story: m.story,
                evidence_path: m.evidence.map(|e| e.path),
            });
        }

        pack_boot_envelope(BootPackInput {
            snapshot: hex::encode(snap.hash),
            as_of_secs,
            scope,
            focus,
            ready_story,
            active_memories,
            budget,
        })
    }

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

    /// Snapshot-pure `ready` queue with optional BFS dependency explanation (`depth` 0..=2,
    /// capped at 64 expanded nodes per page, `ARCHITECTURE.md:41, 105`).
    pub fn ready(
        &mut self,
        args: &ReadyArgs,
        budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        let limit = validate_limit(args.limit)?;
        let depth = args.depth.unwrap_or(0);
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Deferred)
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed starting ready read tx"))?;
        let snap = resolve_snapshot_tx(&tx, args.snapshot.as_deref())?;
        let snap_hex = hex::encode(snap.hash);
        let depth_s = depth.to_string();
        let filter_hash = digest_filter(&[args.epic.as_deref().unwrap_or(""), &depth_s]);
        let after_key = validate_cursor_if_present(
            args.cursor.as_deref(),
            "ready",
            &filter_hash,
            Some(&snap_hex),
            None,
        )?;

        let (ticket_map, _) = load_id_set_map(&tx, IdSetKind::Ticket, &snap.ticket_set)?;
        let (edges, _) = load_edge_set(&tx, &snap.edge_set)?;
        let blocked = load_blocked_stories(&tx, &snap.ticket_set, &snap.edge_set)?;
        let mut tickets = BTreeMap::new();
        for (id, rev) in &ticket_map {
            tickets.insert(id.clone(), load_ticket_rev(&tx, rev)?.record);
        }

        let ordered = select_ready_stories(&tickets, &blocked, args.epic.as_deref());
        let mut node_budget = MAX_EXPLANATION_NODES_PER_PAGE;
        let mut pairs = Vec::new();
        for t in ordered {
            let prio = t.priority.unwrap_or(0);
            let sort_key = format!("{}:{}", 3u8.saturating_sub(prio), t.id);
            if after_key
                .as_deref()
                .is_some_and(|ak| sort_key.as_str() <= ak)
            {
                continue;
            }
            let neighbors = expand_neighbors_bfs(&t.id, depth, &tickets, &edges, &mut node_budget);
            pairs.push((
                sort_key,
                ReadyItem {
                    id: t.id.clone(),
                    epic: t.epic.clone().unwrap_or_default(),
                    title: t.title.clone(),
                    priority: prio,
                    owner: t.owner.clone(),
                    neighbors,
                },
            ));
        }

        pack_paged_list(
            pairs,
            limit,
            budget,
            |key| CursorPayload {
                v: 1,
                op: "ready".to_owned(),
                filter_hash: filter_hash.clone(),
                snapshot: Some(snap_hex.clone()),
                as_of: None,
                incarnation: None,
                generation: None,
                epoch: None,
                key: key.to_owned(),
            },
            |items, next_cursor| ReadyData {
                snapshot: snap_hex.clone(),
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

    let mut ranked: Vec<(u8, i64, String, MemorySearchItem)> = Vec::new();
    for rev in mem_map.values() {
        let m = load_memory_rev(conn, rev)?;
        if !matching_text_ids.contains(&m.text_id) || !memory_matches_filters(&m, args) {
            continue;
        }
        let phrase_flag = u8::from(contains_contiguous_tokens(
            &unicode61_tokens(&m.text),
            &query_tokens,
        ));
        let sort_key = format!(
            "{}:{:020}:{}",
            1 - phrase_flag,
            i64::MAX - m.last_touch,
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
            i64::MAX - m.last_touch,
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

fn resolve_boot_scope(
    args: &BootArgs,
    tickets: &BTreeMap<String, TicketRecord>,
) -> Result<(BootScope, Option<BootFocus>, Option<String>), DomainError> {
    if let Some(story_id) = &args.story {
        let t = tickets.get(story_id).ok_or_else(|| {
            DomainError::new(
                ErrorCode::NotFound,
                format!("story '{story_id}' not found in snapshot"),
            )
        })?;
        if t.kind != TicketKind::Story {
            return Err(DomainError::new(
                ErrorCode::InvalidInput,
                format!("'{story_id}' is an epic, not a story"),
            ));
        }
        return Ok((
            BootScope::Story {
                story_id: story_id.clone(),
            },
            Some(BootFocus {
                kind: TicketKind::Story,
                id: t.id.clone(),
                title: t.title.clone(),
            }),
            t.epic.clone(),
        ));
    }
    if let Some(epic_id) = &args.epic {
        let t = tickets.get(epic_id).ok_or_else(|| {
            DomainError::new(
                ErrorCode::NotFound,
                format!("epic '{epic_id}' not found in snapshot"),
            )
        })?;
        if t.kind != TicketKind::Epic {
            return Err(DomainError::new(
                ErrorCode::InvalidInput,
                format!("'{epic_id}' is a story, not an epic"),
            ));
        }
        let story_ids: BTreeSet<String> = tickets
            .values()
            .filter(|s| s.epic.as_deref() == Some(epic_id.as_str()))
            .map(|s| s.id.clone())
            .collect();
        return Ok((
            BootScope::Epic {
                epic_id: epic_id.clone(),
                story_ids,
            },
            Some(BootFocus {
                kind: TicketKind::Epic,
                id: t.id.clone(),
                title: t.title.clone(),
            }),
            Some(epic_id.clone()),
        ));
    }
    Ok((BootScope::Global, None, None))
}

/// Loads the materialized blocked story IDs for `(ticket_set, edge_set)`.
pub fn load_blocked_stories(
    conn: &Connection,
    ticket_set: &[u8; 32],
    edge_set: &[u8; 32],
) -> Result<BTreeSet<String>, DomainError> {
    let mut stmt = conn
        .prepare("SELECT story FROM blocked_stories WHERE ticket_set = ?1 AND edge_set = ?2")
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed preparing blocked query"))?;
    let rows = stmt
        .query_map(params![ticket_set.as_slice(), edge_set.as_slice()], |r| {
            r.get(0)
        })
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed reading blocked_stories"))?;
    let mut out = BTreeSet::new();
    for row in rows {
        out.insert(
            row.map_err(|_| DomainError::new(ErrorCode::Corrupt, "blocked story decode failed"))?,
        );
    }
    Ok(out)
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

fn contains_contiguous_tokens(haystack: &[String], needle: &[String]) -> bool {
    if needle.is_empty() || needle.len() > haystack.len() {
        return false;
    }
    haystack.windows(needle.len()).any(|w| w == needle)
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
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "memory_fts prepare failed"))?;
    let rows = stmt
        .query_map(params![fts_expr], |r| r.get::<_, i64>(0))
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "memory_fts query failed"))?;
    let mut ids = BTreeSet::new();
    for row in rows {
        ids.insert(row.map_err(|_| DomainError::new(ErrorCode::Corrupt, "fts rowid decode"))?);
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
/// only when advancing; returns `BudgetTooSmall` if even 1 item cannot fit on an empty page.
pub fn pack_paged_list<T, D, FC, FD>(
    mut candidates: Vec<(String, T)>,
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
    let more_beyond_limit = candidates.len() > limit;
    if candidates.len() > limit {
        candidates.truncate(limit);
    }
    if candidates.is_empty() {
        let env = EnvelopeOk {
            v: WIRE_VERSION,
            ok: true,
            data: make_data(Vec::new(), None),
            truncated: false,
        };
        let (encoded, meas) = encode_envelope_with_lf(&env)
            .map_err(|_| DomainError::new(ErrorCode::InternalError, "list encode failed"))?;
        if !fits(meas, budget) {
            return Err(DomainError::new(
                ErrorCode::BudgetTooSmall,
                "empty response exceeds budget",
            )
            .with_details(ErrorDetails {
                needed_tokens: Some(meas.tokens),
                needed_bytes: Some(meas.bytes),
                ..ErrorDetails::default()
            }));
        }
        return Ok(encoded);
    }

    let total = candidates.len();
    for take in (1..=total).rev() {
        let has_more = more_beyond_limit || take < total;
        let next_cursor = if has_more {
            Some(
                encode_cursor(&make_cursor(&candidates[take - 1].0)).map_err(|_| {
                    DomainError::new(ErrorCode::InternalError, "cursor encode failed")
                })?,
            )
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

    let single_cursor = if more_beyond_limit || total > 1 {
        encode_cursor(&make_cursor(&candidates[0].0)).ok()
    } else {
        None
    };
    let single_env = EnvelopeOk {
        v: WIRE_VERSION,
        ok: true,
        data: make_data(vec![candidates[0].1.clone()], single_cursor),
        truncated: more_beyond_limit || total > 1,
    };
    let (_, meas) = encode_envelope_with_lf(&single_env)
        .map_err(|_| DomainError::new(ErrorCode::InternalError, "list encode failed"))?;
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
