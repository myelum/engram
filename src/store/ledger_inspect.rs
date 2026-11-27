//! Ledger `history`, `diff`, and `inspect` read operations.

use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{Connection, TransactionBehavior, params};

use crate::contract::{
    ClaimListItem, CursorPayload, DiffArgs, DiffData, DiffItem, DomainError, EffectiveBudget,
    EnvelopeOk, ErrorCode, ErrorDetails, EvidenceFreshness, HistoryArgs, HistoryData, HistoryItem,
    InspectArgs, InspectData, InspectKind, InspectMemoryItem, InspectTicketItem, InspectView,
    InspectedItem, StoryLiveClaim, TicketKind, TicketNeighbor, WIRE_VERSION,
    encode_envelope_with_lf, fits, format_utc_timestamp, validate_limit,
};
use crate::core::activity::compute_claim_state;
use crate::store::activity_store::load_claim_head_tx;
use crate::store::ledger::{
    LedgerStore, SnapshotHeader, load_current_epoch_tx, load_head_snapshot_tx,
};
use crate::store::ledger_read::{
    digest_filter, load_blocked_stories, pack_paged_list, resolve_snapshot_tx,
    validate_cursor_if_present,
};
use crate::store::ledger_sets::{
    IdSetKind, load_edge_set, load_id_set_map, load_memory_rev, load_ticket_rev,
};

impl LedgerStore {
    /// Snapshot ancestry listing (`history`, newest-first from `snapshot` or HEAD).
    pub fn history(
        &mut self,
        args: &HistoryArgs,
        budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        let limit = validate_limit(args.limit)?;
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Deferred)
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed starting history read tx"))?;
        let anchor = resolve_snapshot_tx(&tx, args.snapshot.as_deref())?;
        let anchor_hex = hex::encode(anchor.hash);
        let filter_hash = digest_filter(&[&anchor_hex]);
        let after_seq = parse_history_cursor(
            args.cursor.as_deref(),
            &filter_hash,
            &anchor_hex,
            anchor.seq,
        )?;
        let pairs = query_history_pairs(&tx, anchor.seq, after_seq, limit)?;

        pack_paged_list(
            pairs,
            limit,
            budget,
            |key| CursorPayload {
                v: 1,
                op: "history".to_owned(),
                filter_hash: filter_hash.clone(),
                snapshot: Some(anchor_hex.clone()),
                as_of: None,
                incarnation: None,
                generation: None,
                epoch: None,
                key: key.to_owned(),
            },
            |items, next_cursor| HistoryData { items, next_cursor },
        )
    }

    /// Structural diff between two snapshots `from` and `to` across all 4 sealed sets.
    pub fn diff(
        &mut self,
        args: &DiffArgs,
        budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        let limit = validate_limit(args.limit)?;
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Deferred)
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed starting diff read tx"))?;
        let from_snap = resolve_snapshot_tx(&tx, Some(&args.from))?;
        let to_snap = resolve_snapshot_tx(&tx, Some(&args.to))?;
        let filter_hash = digest_filter(&[&args.from, &args.to]);
        let after_key = validate_cursor_if_present(
            args.cursor.as_deref(),
            "diff",
            &filter_hash,
            Some(&args.to),
            None,
        )?;

        let mut diffs = Vec::new();
        collect_all_diffs(&tx, &from_snap, &to_snap, &mut diffs)?;
        diffs.sort_by(|a, b| {
            a.kind
                .as_bytes()
                .cmp(b.kind.as_bytes())
                .then_with(|| a.id.as_bytes().cmp(b.id.as_bytes()))
        });

        let pairs: Vec<(String, DiffItem)> = diffs
            .into_iter()
            .filter_map(|item| {
                let key = format!("{}:{}", item.kind, item.id);
                if after_key.as_deref().is_some_and(|ak| key.as_str() <= ak) {
                    None
                } else {
                    Some((key, item))
                }
            })
            .collect();
        pack_paged_list(
            pairs,
            limit,
            budget,
            |key| CursorPayload {
                v: 1,
                op: "diff".to_owned(),
                filter_hash: filter_hash.clone(),
                snapshot: Some(args.to.clone()),
                as_of: None,
                incarnation: None,
                generation: None,
                epoch: None,
                key: key.to_owned(),
            },
            |items, next_cursor| DiffData { items, next_cursor },
        )
    }

    /// Detailed inspection of one memory or ticket revision, with optional live evidence check
    /// (`verifyEvidence`) or aggregated `view:"story"` (`ARCHITECTURE.md:53`).
    pub fn inspect<F>(
        &mut self,
        args: &InspectArgs,
        now_secs: i64,
        budget: EffectiveBudget,
        mut verify_evidence_fn: F,
    ) -> Result<String, DomainError>
    where
        F: FnMut(&str, &str) -> EvidenceFreshness,
    {
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Deferred)
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed starting inspect tx"))?;
        let head = load_head_snapshot_tx(&tx)?;
        let snap = resolve_snapshot_tx(&tx, args.snapshot.as_deref())?;
        let is_head = snap.hash == head.hash;
        let snap_hex = hex::encode(snap.hash);

        let (item, truncated) = match args.kind {
            InspectKind::Memory => (
                inspect_memory_item(
                    &tx,
                    &snap,
                    &args.id,
                    args.verify_evidence,
                    &mut verify_evidence_fn,
                )?,
                false,
            ),
            InspectKind::Ticket => {
                inspect_ticket_item(&tx, &snap, &args.id, args.view, is_head, now_secs)?
            }
        };

        let data = InspectData {
            snapshot: snap_hex,
            item,
        };
        let env = EnvelopeOk {
            v: WIRE_VERSION,
            ok: true,
            data,
            truncated,
        };
        let (encoded, meas) = encode_envelope_with_lf(&env)
            .map_err(|_| DomainError::new(ErrorCode::InternalError, "inspect encode failed"))?;
        if !fits(meas, budget) {
            return Err(DomainError::new(
                ErrorCode::BudgetTooSmall,
                "inspect payload exceeds budget",
            )
            .with_details(ErrorDetails {
                needed_tokens: Some(meas.tokens),
                needed_bytes: Some(meas.bytes),
                ..ErrorDetails::default()
            }));
        }
        Ok(encoded)
    }
}

fn parse_history_cursor(
    cursor: Option<&str>,
    filter_hash: &str,
    anchor_hex: &str,
    anchor_seq: i64,
) -> Result<Option<i64>, DomainError> {
    let Some(k) =
        validate_cursor_if_present(cursor, "history", filter_hash, Some(anchor_hex), None)?
    else {
        return Ok(None);
    };
    let parsed: i64 = k
        .parse()
        .map_err(|_| DomainError::new(ErrorCode::StaleCursor, "invalid history cursor key"))?;
    if parsed < 0 || parsed > anchor_seq {
        return Err(DomainError::new(
            ErrorCode::StaleCursor,
            "history cursor out of snapshot bounds",
        ));
    }
    Ok(Some(parsed))
}

fn query_history_pairs(
    conn: &Connection,
    anchor_seq: i64,
    after_seq: Option<i64>,
    limit: usize,
) -> Result<Vec<(String, HistoryItem)>, DomainError> {
    let mut stmt = conn
        .prepare(
            "SELECT hash, seq, parent, restored_from, at, actor, message
             FROM snapshots WHERE seq <= ?1 AND (?2 IS NULL OR seq < ?2)
             ORDER BY seq DESC LIMIT ?3",
        )
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed preparing history query"))?;
    let fetch_limit = i64::try_from(limit + 1).unwrap_or(101);
    let rows = stmt
        .query_map(params![anchor_seq, after_seq, fetch_limit], |r| {
            Ok((
                r.get::<_, Vec<u8>>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, Option<Vec<u8>>>(2)?,
                r.get::<_, Option<Vec<u8>>>(3)?,
                r.get::<_, i64>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
            ))
        })
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed running history query"))?;
    let mut pairs = Vec::new();
    for row in rows {
        let (hash, seq, parent, restored, at, actor, message) =
            row.map_err(|_| DomainError::new(ErrorCode::Corrupt, "history decode failed"))?;
        pairs.push((
            seq.to_string(),
            HistoryItem {
                snapshot: hex::encode(hash),
                parent: parent.map(hex::encode),
                restored_from: restored.map(hex::encode),
                at: format_utc_timestamp(at),
                actor,
                message,
            },
        ));
    }
    Ok(pairs)
}

fn inspect_memory_item<F>(
    conn: &Connection,
    snap: &SnapshotHeader,
    id: &str,
    verify_evidence: bool,
    verify_evidence_fn: &mut F,
) -> Result<InspectedItem, DomainError>
where
    F: FnMut(&str, &str) -> EvidenceFreshness,
{
    let (active_map, _) = load_id_set_map(conn, IdSetKind::ActiveMemory, &snap.active_memory_set)?;
    let (archived_map, _) =
        load_id_set_map(conn, IdSetKind::ArchivedMemory, &snap.archived_memory_set)?;
    let rev = active_map
        .get(id)
        .or_else(|| archived_map.get(id))
        .copied()
        .ok_or_else(|| DomainError::new(ErrorCode::NotFound, "memory not found in snapshot"))?;
    let m = load_memory_rev(conn, &rev)?;
    let evidence_status = if verify_evidence {
        m.evidence
            .as_ref()
            .map(|ev| verify_evidence_fn(&ev.path, &ev.blob))
    } else {
        None
    };
    Ok(InspectedItem::Memory(InspectMemoryItem {
        id: m.id,
        rev: hex::encode(m.rev),
        kind: m.kind,
        text: m.text,
        pinned: m.pinned,
        archived: m.archived,
        last_touch: format_utc_timestamp(m.last_touch),
        origin: m.origin,
        verification_status: m.verification_status,
        story: m.story,
        evidence: m.evidence,
        evidence_status,
        supersedes: m.supersedes,
        contradicts: m.contradicts,
    }))
}

fn inspect_ticket_item(
    conn: &Connection,
    snap: &SnapshotHeader,
    id: &str,
    view: InspectView,
    is_head: bool,
    now_secs: i64,
) -> Result<(InspectedItem, bool), DomainError> {
    let (ticket_map, _) = load_id_set_map(conn, IdSetKind::Ticket, &snap.ticket_set)?;
    let rev = ticket_map
        .get(id)
        .copied()
        .ok_or_else(|| DomainError::new(ErrorCode::NotFound, "ticket not found in snapshot"))?;
    let stored = load_ticket_rev(conn, &rev)?;
    let t = stored.record;

    if view == InspectView::Story && t.kind != TicketKind::Story {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            "inspect view:'story' requires the target ticket to be a story",
        ));
    }

    if view != InspectView::Story {
        return Ok((
            InspectedItem::Ticket(InspectTicketItem {
                id: t.id,
                rev: hex::encode(stored.rev),
                kind: t.kind,
                title: t.title,
                epic: t.epic,
                status: t.status,
                priority: t.priority,
                owner: t.owner,
                acceptance: t.acceptance,
                blocked: None,
                requires: None,
                dependents: None,
                linked_memories: None,
                live_claim: None,
            }),
            false,
        ));
    }

    let (blocked, reqs, deps, linked, live, truncated) =
        load_story_view_extras(conn, snap, &ticket_map, id, is_head, now_secs)?;
    Ok((
        InspectedItem::Ticket(InspectTicketItem {
            id: t.id,
            rev: hex::encode(stored.rev),
            kind: t.kind,
            title: t.title,
            epic: t.epic,
            status: t.status,
            priority: t.priority,
            owner: t.owner,
            acceptance: t.acceptance,
            blocked: Some(blocked),
            requires: Some(reqs),
            dependents: Some(deps),
            linked_memories: Some(linked),
            live_claim: live,
        }),
        truncated,
    ))
}

type StoryExtras = (
    bool,
    Vec<TicketNeighbor>,
    Vec<TicketNeighbor>,
    Vec<String>,
    Option<StoryLiveClaim>,
    bool,
);

fn load_story_view_extras(
    conn: &Connection,
    snap: &SnapshotHeader,
    ticket_map: &BTreeMap<String, [u8; 32]>,
    id: &str,
    is_head: bool,
    now_secs: i64,
) -> Result<StoryExtras, DomainError> {
    let blocked_set = load_blocked_stories(conn, &snap.ticket_set, &snap.edge_set)?;
    let (edges, _) = load_edge_set(conn, &snap.edge_set)?;
    let mut all_tickets = BTreeMap::new();
    for (tid, trev) in ticket_map {
        all_tickets.insert(tid.clone(), load_ticket_rev(conn, trev)?.record);
    }
    let all_reqs: Vec<TicketNeighbor> = edges
        .iter()
        .filter(|(s, _)| s == id)
        .filter_map(|(_, r)| all_tickets.get(r))
        .filter_map(|tr| {
            Some(TicketNeighbor {
                id: tr.id.clone(),
                status: tr.status?,
                title: tr.title.clone(),
            })
        })
        .collect();
    let all_deps: Vec<TicketNeighbor> = edges
        .iter()
        .filter(|(_, r)| r == id)
        .filter_map(|(s, _)| all_tickets.get(s))
        .filter_map(|tr| {
            Some(TicketNeighbor {
                id: tr.id.clone(),
                status: tr.status?,
                title: tr.title.clone(),
            })
        })
        .collect();
    let (active_map, _) = load_id_set_map(conn, IdSetKind::ActiveMemory, &snap.active_memory_set)?;
    let mut linked = Vec::new();
    for mrev in active_map.values() {
        let m = load_memory_rev(conn, mrev)?;
        if m.story.as_deref() == Some(id) {
            linked.push(m.id);
        }
    }
    linked.sort();
    let truncated = all_reqs.len() > 16 || all_deps.len() > 16 || linked.len() > 32;
    let reqs = all_reqs.into_iter().take(16).collect();
    let deps = all_deps.into_iter().take(16).collect();
    linked.truncate(32);

    let live = if is_head {
        let epoch = load_current_epoch_tx(conn)?;
        let row = load_claim_head_tx(conn, epoch, id)?;
        Some(StoryLiveClaim {
            observed_at: format_utc_timestamp(now_secs),
            claim: row.map(|c| ClaimListItem {
                story: c.story,
                claim_id: c.claim_id.to_string(),
                session: c.session,
                harness: c.harness,
                model: c.model,
                worktree: c.worktree,
                state: compute_claim_state(c.expires_at, now_secs),
                expires_at: format_utc_timestamp(c.expires_at),
            }),
        })
    } else {
        None
    };
    Ok((
        blocked_set.contains(id),
        reqs,
        deps,
        linked,
        live,
        truncated,
    ))
}

fn collect_all_diffs(
    conn: &Connection,
    from_snap: &SnapshotHeader,
    to_snap: &SnapshotHeader,
    out: &mut Vec<DiffItem>,
) -> Result<(), DomainError> {
    collect_id_set_diffs(
        conn,
        IdSetKind::ActiveMemory,
        "memory.active",
        &from_snap.active_memory_set,
        &to_snap.active_memory_set,
        out,
    )?;
    collect_id_set_diffs(
        conn,
        IdSetKind::ArchivedMemory,
        "memory.archived",
        &from_snap.archived_memory_set,
        &to_snap.archived_memory_set,
        out,
    )?;
    collect_id_set_diffs(
        conn,
        IdSetKind::Ticket,
        "ticket",
        &from_snap.ticket_set,
        &to_snap.ticket_set,
        out,
    )?;
    let (from_edges, _) = load_edge_set(conn, &from_snap.edge_set)?;
    let (to_edges, _) = load_edge_set(conn, &to_snap.edge_set)?;
    for e in from_edges.difference(&to_edges) {
        out.push(DiffItem {
            kind: "edge".to_owned(),
            id: format!("{}->{}", e.0, e.1),
            before_rev: Some("present".to_owned()),
            after_rev: None,
        });
    }
    for e in to_edges.difference(&from_edges) {
        out.push(DiffItem {
            kind: "edge".to_owned(),
            id: format!("{}->{}", e.0, e.1),
            before_rev: None,
            after_rev: Some("present".to_owned()),
        });
    }
    Ok(())
}

fn collect_id_set_diffs(
    conn: &Connection,
    set_kind: IdSetKind,
    label: &str,
    from_root: &[u8; 32],
    to_root: &[u8; 32],
    out: &mut Vec<DiffItem>,
) -> Result<(), DomainError> {
    if from_root == to_root {
        return Ok(());
    }
    let (from_map, _) = load_id_set_map(conn, set_kind, from_root)?;
    let (to_map, _) = load_id_set_map(conn, set_kind, to_root)?;
    let mut all_ids = BTreeSet::new();
    all_ids.extend(from_map.keys().cloned());
    all_ids.extend(to_map.keys().cloned());
    for id in all_ids {
        let before = from_map.get(&id);
        let after = to_map.get(&id);
        if before != after {
            out.push(DiffItem {
                kind: label.to_owned(),
                id,
                before_rev: before.map(hex::encode),
                after_rev: after.map(hex::encode),
            });
        }
    }
    Ok(())
}
