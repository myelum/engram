//! Ledger `resume` read operation: story-scoped handoff baseline, dependency diff,
//! live worktree file/check drift verification, and bounded packet packing.

use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{Transaction, TransactionBehavior};

use crate::contract::{
    BootHotItem, DependencyChange, DomainError, EffectiveBudget, ErrorCode, EvidenceFreshness,
    HandoffItem, MemoryKind, ResumeArgs, ResumeBaseline, ResumeFileStatus, ResumeMemoryItem,
    ResumeStory, StoryStatus, TicketKind, TicketNeighbor, format_utc_timestamp,
    parse_utc_timestamp,
};
use crate::core::heat::{PIN_HEAT, compute_heat, floor_to_minute_secs};
use crate::core::resume::{ResumePackInput, evaluate_resume_checks, pack_resume};
use crate::core::tickets::TicketRecord;
use crate::store::handoff_store::load_latest_story_handoff_tx;
use crate::store::ledger::{LedgerStore, load_current_epoch_tx};
use crate::store::ledger_read::resolve_snapshot_tx;
use crate::store::ledger_sets::{
    IdSetKind, load_edge_set, load_id_set_map, load_memory_rev, load_ticket_rev,
};

impl LedgerStore {
    /// Builds a story-scoped `resume` packet combining story objective, dependencies,
    /// latest handoff baseline, dependency changes since handoff, live worktree file/check
    /// freshness, and applicable constraints/memories.
    pub fn resume<F>(
        &mut self,
        args: &ResumeArgs,
        now_secs: i64,
        current_git_head: Option<String>,
        budget: EffectiveBudget,
        mut verify_file_fn: F,
    ) -> Result<String, DomainError>
    where
        F: FnMut(&str, &str) -> EvidenceFreshness,
    {
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Deferred)
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed starting resume read tx"))?;
        let snap = resolve_snapshot_tx(&tx, args.snapshot.as_deref())?;
        let as_of_secs = match &args.as_of {
            Some(s) => parse_utc_timestamp(s, "asOf")?,
            None => floor_to_minute_secs(now_secs),
        };

        let (ticket_map, _) = load_id_set_map(&tx, IdSetKind::Ticket, &snap.ticket_set)?;
        let tickets = load_ticket_records(&tx, &ticket_map)?;
        let story_rec = tickets
            .get(&args.story)
            .filter(|t| t.kind == TicketKind::Story)
            .ok_or_else(|| DomainError::new(ErrorCode::NotFound, "story not found"))?;
        let (edges, _) = load_edge_set(&tx, &snap.edge_set)?;
        let story = build_resume_story(story_rec, &tickets, &edges);

        let epoch = load_current_epoch_tx(&tx)?;
        let handoff = load_latest_story_handoff_tx(&tx, epoch, &args.story, &snap.hash)?;
        let dep_ids: BTreeSet<String> = story.blocked_by.iter().map(|n| n.id.clone()).collect();

        let dependency_changes = match handoff.as_ref() {
            Some(h) => compute_dependency_changes(&tx, &h.snapshot, &dep_ids, &tickets)?,
            None => Vec::new(),
        };

        let (baseline, tracked_files, checks) = evaluate_handoff_baseline(
            handoff.as_ref(),
            current_git_head.as_deref(),
            &dependency_changes,
            &mut verify_file_fn,
        );

        let (constraints, memories) = load_story_constraints_and_memories(
            &tx,
            &snap.active_memory_set,
            &args.story,
            as_of_secs,
            &mut verify_file_fn,
        )?;

        pack_resume(
            ResumePackInput {
                head: hex::encode(snap.hash),
                at: format_utc_timestamp(as_of_secs),
                current_git_head,
                story,
                baseline,
                dependency_changes,
                tracked_files,
                checks,
                constraints,
                memories,
            },
            budget,
        )
    }
}

fn load_ticket_records(
    tx: &Transaction<'_>,
    ticket_map: &BTreeMap<String, [u8; 32]>,
) -> Result<BTreeMap<String, TicketRecord>, DomainError> {
    let mut out = BTreeMap::new();
    for (id, rev) in ticket_map {
        out.insert(id.clone(), load_ticket_rev(tx, rev)?.record);
    }
    Ok(out)
}

fn build_resume_story(
    rec: &TicketRecord,
    tickets: &BTreeMap<String, TicketRecord>,
    edges: &BTreeSet<(String, String)>,
) -> ResumeStory {
    let mut blocked_by = Vec::new();
    let mut unblocks = Vec::new();
    for (story_id, req_id) in edges {
        if story_id == &rec.id
            && let Some(req) = tickets.get(req_id)
        {
            blocked_by.push(TicketNeighbor {
                id: req.id.clone(),
                title: req.title.clone(),
                status: req.status.unwrap_or(StoryStatus::Todo),
            });
        }
        if req_id == &rec.id
            && let Some(dep) = tickets.get(story_id)
        {
            unblocks.push(TicketNeighbor {
                id: dep.id.clone(),
                title: dep.title.clone(),
                status: dep.status.unwrap_or(StoryStatus::Todo),
            });
        }
    }
    blocked_by.sort_by(|a, b| a.id.as_bytes().cmp(b.id.as_bytes()));
    unblocks.sort_by(|a, b| a.id.as_bytes().cmp(b.id.as_bytes()));
    ResumeStory {
        id: rec.id.clone(),
        epic: rec.epic.clone().unwrap_or_default(),
        title: rec.title.clone(),
        status: rec.status.unwrap_or(StoryStatus::Todo),
        priority: rec.priority.unwrap_or(0),
        owner: rec.owner.clone(),
        acceptance: rec.acceptance.clone(),
        blocked_by,
        unblocks,
    }
}

fn compute_dependency_changes(
    tx: &Transaction<'_>,
    handoff_snapshot_hex: &str,
    current_dep_ids: &BTreeSet<String>,
    current_tickets: &BTreeMap<String, TicketRecord>,
) -> Result<Vec<DependencyChange>, DomainError> {
    let Ok(prev_snap) = resolve_snapshot_tx(tx, Some(handoff_snapshot_hex)) else {
        return Ok(Vec::new());
    };
    let (prev_ticket_map, _) = load_id_set_map(tx, IdSetKind::Ticket, &prev_snap.ticket_set)?;
    let mut changes = Vec::new();
    for dep_id in current_dep_ids {
        let after_rec = current_tickets.get(dep_id);
        let after_status = after_rec.and_then(|t| t.status);
        let before_status = match prev_ticket_map.get(dep_id) {
            Some(rev) => load_ticket_rev(tx, rev)?.record.status,
            None => None,
        };
        if before_status != after_status {
            changes.push(DependencyChange {
                id: dep_id.clone(),
                title: after_rec.map(|t| t.title.clone()).unwrap_or_default(),
                before: before_status,
                after: after_status,
            });
        }
    }
    Ok(changes)
}

fn evaluate_handoff_baseline<F>(
    handoff: Option<&HandoffItem>,
    current_git_head: Option<&str>,
    dependency_changes: &[DependencyChange],
    verify_file_fn: &mut F,
) -> (
    Option<ResumeBaseline>,
    Vec<ResumeFileStatus>,
    Vec<crate::contract::ResumeCheckStatus>,
)
where
    F: FnMut(&str, &str) -> EvidenceFreshness,
{
    let Some(h) = handoff else {
        return (None, Vec::new(), Vec::new());
    };
    let git_head_changed = match (h.git_head.as_deref(), current_git_head) {
        (Some(prev), Some(curr)) => Some(prev != curr),
        _ => None,
    };
    let baseline = ResumeBaseline {
        handoff_id: h.handoff_id.clone(),
        created_at: h.created_at.clone(),
        snapshot: h.snapshot.clone(),
        snapshot_drifted: h.snapshot_drifted,
        git_head: h.git_head.clone(),
        git_head_changed,
        branch: h.branch.clone(),
        summary: h.summary.clone(),
        next_steps: h.next_steps.clone(),
        open_questions: h.open_questions.clone(),
        verification: h.verification.clone(),
        notes: h.notes.clone(),
    };
    let tracked_files: Vec<ResumeFileStatus> = h
        .tracked_files
        .iter()
        .map(|f| ResumeFileStatus {
            path: f.path.clone(),
            expected_blob: f.blob.clone(),
            freshness: verify_file_fn(&f.path, &f.blob),
        })
        .collect();
    let checks = evaluate_resume_checks(
        h.git_head.as_deref(),
        current_git_head,
        &tracked_files,
        &h.checks,
        dependency_changes,
    );
    (Some(baseline), tracked_files, checks)
}

fn load_story_constraints_and_memories<F>(
    tx: &Transaction<'_>,
    active_memory_set: &[u8; 32],
    story_id: &str,
    as_of_secs: i64,
    verify_file_fn: &mut F,
) -> Result<(Vec<BootHotItem>, Vec<ResumeMemoryItem>), DomainError>
where
    F: FnMut(&str, &str) -> EvidenceFreshness,
{
    let (active_map, _) = load_id_set_map(tx, IdSetKind::ActiveMemory, active_memory_set)?;
    let mut constraints = Vec::new();
    let mut memories = Vec::new();
    for rev in active_map.values() {
        let m = load_memory_rev(tx, rev)?;
        if m.pinned {
            let path = (m.kind == MemoryKind::File)
                .then(|| m.evidence.as_ref().map(|e| e.path.clone()))
                .flatten();
            constraints.push(BootHotItem {
                id: m.id,
                kind: m.kind,
                text: m.text,
                heat: PIN_HEAT,
                path,
            });
            continue;
        }
        if m.story.as_deref() == Some(story_id) {
            let heat = compute_heat(m.kind, false, m.last_touch, as_of_secs);
            let (path, freshness) = match &m.evidence {
                Some(ev) => (
                    Some(ev.path.clone()),
                    Some(verify_file_fn(&ev.path, &ev.blob)),
                ),
                None => (None, None),
            };
            memories.push(ResumeMemoryItem {
                id: m.id,
                kind: m.kind,
                text: m.text,
                heat,
                path,
                freshness,
            });
        }
    }
    constraints.sort_by(|a, b| a.id.as_bytes().cmp(b.id.as_bytes()));
    memories.sort_by(|a, b| {
        b.heat
            .cmp(&a.heat)
            .then_with(|| a.id.as_bytes().cmp(b.id.as_bytes()))
    });
    Ok((constraints, memories))
}
