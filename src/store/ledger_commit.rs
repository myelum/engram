//! Atomic commit change application, lazy archive bucket access, workflow transition checks,
//! write-time pin admission, and post-commit claim revocation.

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
use crate::store::ledger::{SnapshotHeader, decode_hex_hash};
use crate::store::ledger_sets::{
    BucketHashes, IdSetKind, StoredMemoryRev, insert_memory_rev, insert_ticket_rev,
    intern_memory_text, load_edge_set, load_id_set_buckets, load_id_set_map, load_memory_rev,
    load_single_id_bucket, load_ticket_rev, lookup_id_in_set_bucket, persist_edge_set_updates,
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

/// Lazily loads only archive buckets touched by `memory.archive` / `memory.restore` so ordinary
/// commits and touches never walk the archive (`ARCHITECTURE.md:103`).
struct LazyArchiveBuckets {
    buckets: BucketHashes,
    loaded: BTreeMap<u8, BTreeMap<String, [u8; 32]>>,
}

impl LazyArchiveBuckets {
    fn new(buckets: BucketHashes) -> Self {
        Self {
            buckets,
            loaded: BTreeMap::new(),
        }
    }

    fn contains(&self, tx: &Transaction<'_>, id: &str) -> Result<bool, DomainError> {
        let bidx = bucket_index(id);
        if let Some(bucket_map) = self.loaded.get(&bidx) {
            return Ok(bucket_map.contains_key(id));
        }
        Ok(lookup_id_in_set_bucket(tx, IdSetKind::ArchivedMemory, &self.buckets, id)?.is_some())
    }

    fn ensure_bucket_mut(
        &mut self,
        tx: &Transaction<'_>,
        bidx: u8,
    ) -> Result<&mut BTreeMap<String, [u8; 32]>, DomainError> {
        if !self.loaded.contains_key(&bidx) {
            let bhash = &self.buckets[usize::from(bidx)];
            let rows = load_single_id_bucket(tx, IdSetKind::ArchivedMemory, bhash)?;
            self.loaded.insert(bidx, rows);
        }
        self.loaded
            .get_mut(&bidx)
            .ok_or_else(|| DomainError::new(ErrorCode::InternalError, "archive bucket missing"))
    }

    fn flattened_touched(&self, touched: &BTreeSet<u8>) -> BTreeMap<String, [u8; 32]> {
        let mut flat = BTreeMap::new();
        for bidx in touched {
            let Some(rows) = self.loaded.get(bidx) else {
                continue;
            };
            flat.extend(rows.iter().map(|(id, rev)| (id.clone(), *rev)));
        }
        flat
    }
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
    let archived_buckets =
        load_id_set_buckets(tx, IdSetKind::ArchivedMemory, &head.archived_memory_set)?;
    let mut archived = LazyArchiveBuckets::new(archived_buckets);
    let (mut ticket_rev_map, ticket_buckets) =
        load_id_set_map(tx, IdSetKind::Ticket, &head.ticket_set)?;
    let (mut edges, edge_buckets) = load_edge_set(tx, &head.edge_set)?;

    let mut tickets: BTreeMap<String, TicketRecord> = BTreeMap::new();
    let mut initial_statuses: BTreeMap<String, Option<StoryStatus>> = BTreeMap::new();
    for (id, rev) in &ticket_rev_map {
        let rec = load_ticket_rev(tx, rev)?.record;
        initial_statuses.insert(id.clone(), rec.status);
        tickets.insert(id.clone(), rec);
    }

    let mut st = CommitMutState {
        active_map: &mut active_map,
        archived: &mut archived,
        ticket_rev_map: &mut ticket_rev_map,
        tickets: &mut tickets,
        edges: &mut edges,
        touched_active: BTreeSet::new(),
        touched_archived: BTreeSet::new(),
        touched_tickets: BTreeSet::new(),
        touched_edges: BTreeSet::new(),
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
        archived_this_commit,
        ..
    } = st;

    enforce_state_caps(active_map.len(), tickets.len(), edges.len())?;
    validate_pins_on_commit(tx, &active_map)?;
    for archived_id in &archived_this_commit {
        validate_ticket_archive(archived_id, &tickets, &edges)?;
    }
    let transitioned = compute_final_transitioned(&initial_statuses, &tickets);
    let validated = validate_ticket_graph(&tickets, &edges, &transitioned)?;

    let (active_root, archived_root, ticket_root, edge_root) = persist_commit_sets(
        tx,
        head,
        (&active_buckets, &active_map, &touched_active),
        (&archived_buckets, &archived, &touched_archived),
        (&ticket_buckets, &ticket_rev_map, &touched_tickets),
        (&edge_buckets, &edges, &touched_edges),
    )?;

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

type IdSetUpdate<'a> = (
    &'a BucketHashes,
    &'a BTreeMap<String, [u8; 32]>,
    &'a BTreeSet<u8>,
);
type ArchiveUpdate<'a> = (&'a BucketHashes, &'a LazyArchiveBuckets, &'a BTreeSet<u8>);
type EdgeSetUpdate<'a> = (
    &'a BucketHashes,
    &'a BTreeSet<(String, String)>,
    &'a BTreeSet<u8>,
);

type CommitSetRoots = ([u8; 32], [u8; 32], [u8; 32], [u8; 32]);

fn persist_commit_sets(
    tx: &Transaction<'_>,
    head: &SnapshotHeader,
    active: IdSetUpdate<'_>,
    archived: ArchiveUpdate<'_>,
    ticket: IdSetUpdate<'_>,
    edge: EdgeSetUpdate<'_>,
) -> Result<CommitSetRoots, DomainError> {
    let active_root = if active.2.is_empty() {
        head.active_memory_set
    } else {
        persist_id_set_updates(tx, IdSetKind::ActiveMemory, active.0, active.1, active.2)?
    };
    let archived_root = if archived.2.is_empty() {
        head.archived_memory_set
    } else {
        let flat = archived.1.flattened_touched(archived.2);
        persist_id_set_updates(tx, IdSetKind::ArchivedMemory, archived.0, &flat, archived.2)?
    };
    let ticket_root = if ticket.2.is_empty() {
        head.ticket_set
    } else {
        persist_id_set_updates(tx, IdSetKind::Ticket, ticket.0, ticket.1, ticket.2)?
    };
    let edge_root = if edge.2.is_empty() {
        head.edge_set
    } else {
        persist_edge_set_updates(tx, edge.0, edge.1, edge.2)?
    };
    Ok((active_root, archived_root, ticket_root, edge_root))
}

fn compute_final_transitioned(
    initial: &BTreeMap<String, Option<StoryStatus>>,
    final_tickets: &BTreeMap<String, TicketRecord>,
) -> BTreeSet<String> {
    let mut transitioned = BTreeSet::new();
    for (id, rec) in final_tickets {
        if matches!(rec.status, Some(StoryStatus::Doing | StoryStatus::Done))
            && initial.get(id).copied().flatten() != rec.status
        {
            transitioned.insert(id.clone());
        }
    }
    transitioned
}

fn enforce_state_caps(
    active_len: usize,
    ticket_len: usize,
    edge_len: usize,
) -> Result<(), DomainError> {
    if active_len > MAX_ACTIVE_MEMORIES {
        return Err(DomainError::new(
            ErrorCode::CapacityLimit,
            "active memory count exceeds 4096 limit",
        ));
    }
    if ticket_len > MAX_TICKETS {
        return Err(DomainError::new(
            ErrorCode::CapacityLimit,
            "active ticket count exceeds 2048 limit",
        ));
    }
    if edge_len > MAX_EDGES {
        return Err(DomainError::new(
            ErrorCode::CapacityLimit,
            "edge count exceeds 8192 limit",
        ));
    }
    Ok(())
}

struct CommitMutState<'a> {
    active_map: &'a mut BTreeMap<String, [u8; 32]>,
    archived: &'a mut LazyArchiveBuckets,
    ticket_rev_map: &'a mut BTreeMap<String, [u8; 32]>,
    tickets: &'a mut BTreeMap<String, TicketRecord>,
    edges: &'a mut BTreeSet<(String, String)>,
    touched_active: BTreeSet<u8>,
    touched_archived: BTreeSet<u8>,
    touched_tickets: BTreeSet<u8>,
    touched_edges: BTreeSet<u8>,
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
                return Err(DomainError::new(ErrorCode::NotFound, "ticket not found"));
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
                return Err(DomainError::new(ErrorCode::Conflict, "edge already exists"));
            }
            st.touched_edges.insert(bucket_index(story));
            Ok(())
        }
        ChangeOp::EdgeRemove { story, requires } => {
            if !st.edges.remove(&(story.clone(), requires.clone())) {
                return Err(DomainError::new(ErrorCode::NotFound, "edge not found"));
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
            let prev_rev =
                st.active_map.get(id).copied().ok_or_else(|| {
                    DomainError::new(ErrorCode::NotFound, "active memory not found")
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
            let prev_rev = st
                .active_map
                .remove(id)
                .ok_or_else(|| DomainError::new(ErrorCode::NotFound, "active memory not found"))?;
            let prev = load_memory_rev(tx, &prev_rev)?;
            let rev = insert_memory_rev(
                tx,
                &preimage_from_stored(&prev, true, prev.last_touch),
                prev.text_id,
            )?;
            let bidx = bucket_index(id);
            st.archived
                .ensure_bucket_mut(tx, bidx)?
                .insert(id.clone(), rev);
            st.touched_active.insert(bidx);
            st.touched_archived.insert(bidx);
        }
        ChangeOp::MemoryRestore { id } => {
            let bidx = bucket_index(id);
            let prev_rev = st
                .archived
                .ensure_bucket_mut(tx, bidx)?
                .remove(id)
                .ok_or_else(|| {
                    DomainError::new(ErrorCode::NotFound, "archived memory not found")
                })?;
            let prev = load_memory_rev(tx, &prev_rev)?;
            // Spec 103 & 135: restore reactivates the same observation without reheating lastTouch.
            let rev = insert_memory_rev(
                tx,
                &preimage_from_stored(&prev, false, prev.last_touch),
                prev.text_id,
            )?;
            st.active_map.insert(id.clone(), rev);
            st.touched_active.insert(bidx);
            st.touched_archived.insert(bidx);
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
    if st.archived.contains(tx, id)? {
        return Err(DomainError::new(
            ErrorCode::InvalidTransition,
            "memory is archived; use memory.restore explicitly",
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
                "cannot reuse archived ticket ID",
            ));
        }
        let prev_kind: Option<String> = tx
            .query_row(
                "SELECT kind FROM ticket_rev WHERE logical_id = ?1 LIMIT 1",
                params![id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|_| {
                DomainError::new(ErrorCode::IoError, "ticket kind history lookup failed")
            })?;
        if let Some(pk) = prev_kind
            && TicketKind::parse_str(&pk)? != *kind
        {
            return Err(DomainError::new(
                ErrorCode::InvalidTransition,
                "cannot reuse logical ticket ID with a different kind",
            ));
        }
    }
    if let Some(existing) = st.tickets.get(id) {
        if existing.kind != *kind {
            return Err(DomainError::new(
                ErrorCode::InvalidTransition,
                "cannot change ticket kind between epic and story",
            ));
        }
        validate_story_status_edge(existing.status, *status)?;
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

/// Enforces `ARCHITECTURE.md:105`: stories move `todo -> doing -> done` and reopen explicitly to `todo`.
fn validate_story_status_edge(
    old_status: Option<StoryStatus>,
    new_status: Option<StoryStatus>,
) -> Result<(), DomainError> {
    let (Some(old), Some(new)) = (old_status, new_status) else {
        return Ok(());
    };
    let allowed = matches!(
        (old, new),
        (StoryStatus::Todo, StoryStatus::Todo | StoryStatus::Doing)
            | (
                StoryStatus::Doing,
                StoryStatus::Todo | StoryStatus::Doing | StoryStatus::Done
            )
            | (StoryStatus::Done, StoryStatus::Done | StoryStatus::Todo)
    );
    if !allowed {
        return Err(DomainError::new(
            ErrorCode::InvalidTransition,
            "invalid story status transition; move todo -> doing -> done or reopen to todo",
        ));
    }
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
                "referenced memory revision does not exist",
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
