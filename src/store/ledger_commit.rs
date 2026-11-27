//! Atomic commit change application, write-time pin admission, and post-commit claim revocation.

use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{OptionalExtension, Transaction, params};

use crate::contract::{
    BootHotItem, ChangeOp, DomainError, ErrorCode, ErrorDetails, MemoryKind, StoryStatus,
    TicketKind, check_pin_admission,
};
use crate::core::heat::PIN_HEAT;
use crate::core::ledger::{
    MAX_ACTIVE_MEMORIES, MAX_EDGES, MAX_TICKETS, MemoryRevPreimage, bucket_index,
};
use crate::core::tickets::{TicketRecord, validate_ticket_archive, validate_ticket_graph};
use crate::store::activity_store::delete_claim_head_tx;
use crate::store::ledger::{SnapshotHeader, decode_hex_hash};
use crate::store::ledger_sets::{
    IdSetKind, StoredMemoryRev, insert_memory_rev, insert_ticket_rev, intern_memory_text,
    load_edge_set, load_id_set_map, load_memory_rev, load_ticket_rev, persist_edge_set_updates,
    persist_id_set_updates,
};

/// Result of validating and persisting CoW bucket updates for one commit.
pub struct AppliedCommit {
    pub active_root: [u8; 32],
    pub archived_root: [u8; 32],
    pub ticket_root: [u8; 32],
    pub edge_root: [u8; 32],
    pub tickets: BTreeMap<String, TicketRecord>,
    pub blocked_stories: BTreeSet<String>,
}

/// Applies ordered `changes[]` onto `head`, validates caps/pins/DAG, and persists only touched buckets.
pub fn apply_commit_changes(
    tx: &Transaction<'_>,
    head: &SnapshotHeader,
    changes: &[ChangeOp],
    now_secs: i64,
) -> Result<AppliedCommit, DomainError> {
    let (mut active_map, active_buckets) =
        load_id_set_map(tx, IdSetKind::ActiveMemory, &head.active_memory_set)?;
    let (mut archived_map, archived_buckets) =
        load_id_set_map(tx, IdSetKind::ArchivedMemory, &head.archived_memory_set)?;
    let (mut ticket_rev_map, ticket_buckets) =
        load_id_set_map(tx, IdSetKind::Ticket, &head.ticket_set)?;
    let (mut edges, edge_buckets) = load_edge_set(tx, &head.edge_set)?;

    let mut tickets: BTreeMap<String, TicketRecord> = BTreeMap::new();
    for (id, rev) in &ticket_rev_map {
        tickets.insert(id.clone(), load_ticket_rev(tx, rev)?.record);
    }

    let mut st = CommitMutState {
        active_map: &mut active_map,
        archived_map: &mut archived_map,
        ticket_rev_map: &mut ticket_rev_map,
        tickets: &mut tickets,
        edges: &mut edges,
        touched_active: BTreeSet::new(),
        touched_archived: BTreeSet::new(),
        touched_tickets: BTreeSet::new(),
        touched_edges: BTreeSet::new(),
        transitioned: BTreeSet::new(),
        archived_this_commit: Vec::new(),
    };
    for op in changes {
        apply_single_change(tx, op, now_secs, &mut st)?;
    }
    let CommitMutState {
        touched_active,
        touched_archived,
        touched_tickets,
        touched_edges,
        transitioned,
        archived_this_commit,
        ..
    } = st;

    enforce_state_caps(active_map.len(), tickets.len(), edges.len())?;
    validate_pins_on_commit(tx, &active_map)?;
    for archived_id in &archived_this_commit {
        validate_ticket_archive(archived_id, &tickets, &edges)?;
    }
    let validated = validate_ticket_graph(&tickets, &edges, &transitioned)?;

    let active_root = persist_id_set_updates(
        tx,
        IdSetKind::ActiveMemory,
        &active_buckets,
        &active_map,
        &touched_active,
    )?;
    let archived_root = persist_id_set_updates(
        tx,
        IdSetKind::ArchivedMemory,
        &archived_buckets,
        &archived_map,
        &touched_archived,
    )?;
    let ticket_root = persist_id_set_updates(
        tx,
        IdSetKind::Ticket,
        &ticket_buckets,
        &ticket_rev_map,
        &touched_tickets,
    )?;
    let edge_root = persist_edge_set_updates(tx, &edge_buckets, &edges, &touched_edges)?;

    for blocked in &validated.blocked_stories {
        tx.execute(
            "INSERT OR IGNORE INTO blocked_stories (ticket_set, edge_set, story) VALUES (?1, ?2, ?3)",
            params![ticket_root.as_slice(), edge_root.as_slice(), blocked],
        )
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed materializing blocked story"))?;
    }

    Ok(AppliedCommit {
        active_root,
        archived_root,
        ticket_root,
        edge_root,
        tickets,
        blocked_stories: validated.blocked_stories,
    })
}

fn enforce_state_caps(
    active_len: usize,
    ticket_len: usize,
    edge_len: usize,
) -> Result<(), DomainError> {
    if active_len > MAX_ACTIVE_MEMORIES {
        return Err(DomainError::new(
            ErrorCode::CapacityLimit,
            format!("active memory count exceeds {MAX_ACTIVE_MEMORIES}"),
        ));
    }
    if ticket_len > MAX_TICKETS {
        return Err(DomainError::new(
            ErrorCode::CapacityLimit,
            format!("active ticket count exceeds {MAX_TICKETS}"),
        ));
    }
    if edge_len > MAX_EDGES {
        return Err(DomainError::new(
            ErrorCode::CapacityLimit,
            format!("edge count exceeds {MAX_EDGES}"),
        ));
    }
    Ok(())
}

struct CommitMutState<'a> {
    active_map: &'a mut BTreeMap<String, [u8; 32]>,
    archived_map: &'a mut BTreeMap<String, [u8; 32]>,
    ticket_rev_map: &'a mut BTreeMap<String, [u8; 32]>,
    tickets: &'a mut BTreeMap<String, TicketRecord>,
    edges: &'a mut BTreeSet<(String, String)>,
    touched_active: BTreeSet<u8>,
    touched_archived: BTreeSet<u8>,
    touched_tickets: BTreeSet<u8>,
    touched_edges: BTreeSet<u8>,
    transitioned: BTreeSet<String>,
    archived_this_commit: Vec<String>,
}

fn apply_single_change(
    tx: &Transaction<'_>,
    op: &ChangeOp,
    now_secs: i64,
    st: &mut CommitMutState<'_>,
) -> Result<(), DomainError> {
    match op {
        ChangeOp::MemoryPut { .. } => apply_memory_put(tx, op, now_secs, st),
        ChangeOp::MemoryTouch { .. }
        | ChangeOp::MemoryArchive { .. }
        | ChangeOp::MemoryRestore { .. } => apply_memory_lifecycle(tx, op, now_secs, st),
        ChangeOp::TicketPut { .. } => apply_ticket_put(tx, op, st),
        ChangeOp::TicketArchive { id } => {
            if st.tickets.remove(id).is_none() {
                return Err(DomainError::new(
                    ErrorCode::NotFound,
                    format!("ticket '{id}' not found"),
                ));
            }
            st.ticket_rev_map.remove(id);
            st.touched_tickets.insert(bucket_index(id));
            st.archived_this_commit.push(id.clone());
            tx.execute(
                "INSERT OR IGNORE INTO archived_ticket_ids (logical_id, first_archived_at) VALUES (?1, ?2)",
                params![id, now_secs],
            )
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed recording archived ticket"))?;
            Ok(())
        }
        ChangeOp::EdgeAdd { story, requires } => {
            if !st.edges.insert((story.clone(), requires.clone())) {
                return Err(DomainError::new(
                    ErrorCode::Conflict,
                    format!("edge '{story}' -> '{requires}' already exists"),
                ));
            }
            st.touched_edges.insert(bucket_index(story));
            Ok(())
        }
        ChangeOp::EdgeRemove { story, requires } => {
            if !st.edges.remove(&(story.clone(), requires.clone())) {
                return Err(DomainError::new(
                    ErrorCode::NotFound,
                    format!("edge '{story}' -> '{requires}' not found"),
                ));
            }
            st.touched_edges.insert(bucket_index(story));
            Ok(())
        }
    }
}

fn apply_memory_lifecycle(
    tx: &Transaction<'_>,
    op: &ChangeOp,
    now_secs: i64,
    st: &mut CommitMutState<'_>,
) -> Result<(), DomainError> {
    match op {
        ChangeOp::MemoryTouch { id } => {
            let prev_rev = st.active_map.get(id).copied().ok_or_else(|| {
                DomainError::new(
                    ErrorCode::NotFound,
                    format!("active memory '{id}' not found"),
                )
            })?;
            let prev = load_memory_rev(tx, &prev_rev)?;
            let rev = insert_memory_rev(
                tx,
                &preimage_from_stored(&prev, false, now_secs),
                prev.text_id,
            )?;
            st.active_map.insert(id.clone(), rev);
            st.touched_active.insert(bucket_index(id));
        }
        ChangeOp::MemoryArchive { id } => {
            let prev_rev = st.active_map.remove(id).ok_or_else(|| {
                DomainError::new(
                    ErrorCode::NotFound,
                    format!("active memory '{id}' not found"),
                )
            })?;
            let prev = load_memory_rev(tx, &prev_rev)?;
            let rev = insert_memory_rev(
                tx,
                &preimage_from_stored(&prev, true, prev.last_touch),
                prev.text_id,
            )?;
            st.archived_map.insert(id.clone(), rev);
            st.touched_active.insert(bucket_index(id));
            st.touched_archived.insert(bucket_index(id));
        }
        ChangeOp::MemoryRestore { id } => {
            let prev_rev = st.archived_map.remove(id).ok_or_else(|| {
                DomainError::new(
                    ErrorCode::NotFound,
                    format!("archived memory '{id}' not found"),
                )
            })?;
            let prev = load_memory_rev(tx, &prev_rev)?;
            let rev = insert_memory_rev(
                tx,
                &preimage_from_stored(&prev, false, now_secs),
                prev.text_id,
            )?;
            st.active_map.insert(id.clone(), rev);
            st.touched_active.insert(bucket_index(id));
            st.touched_archived.insert(bucket_index(id));
        }
        _ => {}
    }
    Ok(())
}

fn apply_memory_put(
    tx: &Transaction<'_>,
    op: &ChangeOp,
    now_secs: i64,
    st: &mut CommitMutState<'_>,
) -> Result<(), DomainError> {
    let ChangeOp::MemoryPut {
        id,
        kind,
        text,
        pinned,
        story,
        origin,
        verification_status,
        evidence,
        supersedes,
        contradicts,
    } = op
    else {
        return Ok(());
    };
    if st.archived_map.contains_key(id) {
        return Err(DomainError::new(
            ErrorCode::InvalidTransition,
            format!("memory '{id}' is archived; use memory.restore explicitly"),
        ));
    }
    verify_revision_links_exist(tx, supersedes, contradicts)?;
    let (text_id, text_hash) = intern_memory_text(tx, text)?;
    let rev = insert_memory_rev(
        tx,
        &MemoryRevPreimage {
            id: id.clone(),
            kind: *kind,
            text_hash,
            story: story.clone(),
            archived: false,
            pinned: *pinned,
            last_touch: now_secs,
            origin: origin.clone(),
            verification_status: *verification_status,
            evidence: evidence.clone(),
            supersedes: supersedes.clone(),
            contradicts: contradicts.clone(),
        },
        text_id,
    )?;
    st.active_map.insert(id.clone(), rev);
    st.touched_active.insert(bucket_index(id));
    Ok(())
}

fn apply_ticket_put(
    tx: &Transaction<'_>,
    op: &ChangeOp,
    st: &mut CommitMutState<'_>,
) -> Result<(), DomainError> {
    let ChangeOp::TicketPut {
        id,
        kind,
        title,
        epic,
        status,
        priority,
        owner,
        acceptance,
    } = op
    else {
        return Ok(());
    };
    if !st.tickets.contains_key(id) {
        let was_archived: Option<i64> = tx
            .query_row(
                "SELECT 1 FROM archived_ticket_ids WHERE logical_id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|_| DomainError::new(ErrorCode::IoError, "archived ticket lookup failed"))?;
        if was_archived.is_some() {
            return Err(DomainError::new(
                ErrorCode::InvalidTransition,
                format!("cannot reuse archived ticket ID '{id}'"),
            ));
        }
    }
    let old_status = st.tickets.get(id).and_then(|t| t.status);
    if matches!(status, Some(StoryStatus::Doing | StoryStatus::Done)) && old_status != *status {
        st.transitioned.insert(id.clone());
    }
    let rec = TicketRecord {
        id: id.clone(),
        kind: *kind,
        epic: epic.clone(),
        title: title.clone(),
        priority: *priority,
        owner: owner.clone(),
        acceptance: acceptance.clone(),
        status: *status,
    };
    let rev = insert_ticket_rev(tx, &rec)?;
    st.tickets.insert(id.clone(), rec);
    st.ticket_rev_map.insert(id.clone(), rev);
    st.touched_tickets.insert(bucket_index(id));
    Ok(())
}

/// Converts a hydrated `StoredMemoryRev` back into its canonical hash preimage.
#[must_use]
pub fn preimage_from_stored(
    m: &StoredMemoryRev,
    archived: bool,
    last_touch: i64,
) -> MemoryRevPreimage {
    MemoryRevPreimage {
        id: m.id.clone(),
        kind: m.kind,
        text_hash: m.text_hash,
        story: m.story.clone(),
        archived,
        pinned: m.pinned,
        last_touch,
        origin: m.origin.clone(),
        verification_status: m.verification_status,
        evidence: m.evidence.clone(),
        supersedes: m.supersedes.clone(),
        contradicts: m.contradicts.clone(),
    }
}

fn verify_revision_links_exist(
    tx: &Transaction<'_>,
    supersedes: &[String],
    contradicts: &[String],
) -> Result<(), DomainError> {
    for rev_hex in supersedes.iter().chain(contradicts.iter()) {
        let rev_hash = decode_hex_hash(rev_hex)?;
        let exists: Option<i64> = tx
            .query_row(
                "SELECT 1 FROM memory_rev WHERE rev = ?1",
                params![rev_hash.as_slice()],
                |r| r.get(0),
            )
            .optional()
            .map_err(|_| DomainError::new(ErrorCode::IoError, "revision link lookup failed"))?;
        if exists.is_none() {
            return Err(DomainError::new(
                ErrorCode::NotFound,
                format!("referenced memory revision '{rev_hex}' does not exist"),
            ));
        }
    }
    Ok(())
}

fn validate_pins_on_commit(
    tx: &Transaction<'_>,
    active_map: &BTreeMap<String, [u8; 32]>,
) -> Result<(), DomainError> {
    let mut pins: Vec<BootHotItem> = Vec::new();
    for rev in active_map.values() {
        let m = load_memory_rev(tx, rev)?;
        if !m.pinned {
            continue;
        }
        let path = (m.kind == MemoryKind::File)
            .then(|| m.evidence.as_ref().map(|e| e.path.clone()))
            .flatten();
        pins.push(BootHotItem {
            id: m.id,
            kind: m.kind,
            text: m.text,
            heat: PIN_HEAT,
            path,
        });
    }
    pins.sort_by(|a, b| a.id.as_bytes().cmp(b.id.as_bytes()));
    check_pin_admission(&pins).map_err(|needed| {
        DomainError::new(
            ErrorCode::PinLimit,
            "active pins exceed commit-time admission limit (350 tokens / 1536 bytes)",
        )
        .with_details(ErrorDetails {
            needed_tokens: Some(needed.tokens),
            needed_bytes: Some(needed.bytes),
            ..ErrorDetails::default()
        })
    })?;
    Ok(())
}

/// Revokes any remaining live claims whose stories became archived, done, or blocked after commit.
pub fn revoke_ineligible_claims_tx(
    tx: &Transaction<'_>,
    epoch: i64,
    snap_hash: &[u8; 32],
    now_secs: i64,
    tickets: &BTreeMap<String, TicketRecord>,
    blocked_stories: &BTreeSet<String>,
) -> Result<(), DomainError> {
    let mut to_revoke = Vec::new();
    {
        let mut stmt = tx
            .prepare(
                "SELECT story, claim_id, run, turn, session, harness, model, worktree
                 FROM claim_heads WHERE epoch = ?1",
            )
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed scanning claims"))?;
        let rows = stmt
            .query_map(params![epoch], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                ))
            })
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed querying claims"))?;
        for row in rows {
            let item =
                row.map_err(|_| DomainError::new(ErrorCode::IoError, "claim decode failed"))?;
            let eligible = tickets.get(&item.0).is_some_and(|t| {
                t.kind == TicketKind::Story
                    && t.status != Some(StoryStatus::Done)
                    && !blocked_stories.contains(&item.0)
            });
            if !eligible {
                to_revoke.push(item);
            }
        }
    }
    for (story, claim_id, run, turn, session, harness, model, worktree) in to_revoke {
        tx.execute(
            "INSERT INTO activity_events (
                kind, at, snapshot, story, epoch, claim_id, run, turn, session, harness, model, worktree
             ) VALUES ('revoked', ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                now_secs,
                snap_hash.as_slice(),
                story,
                epoch,
                claim_id,
                run,
                turn,
                session,
                harness,
                model,
                worktree,
            ],
        )
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed recording revoked event"))?;
        delete_claim_head_tx(tx, epoch, &story)?;
    }
    Ok(())
}
