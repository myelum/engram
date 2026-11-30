//! v1.6 commit rules, checked inside the write transaction before any write. Only the operator
//! channel changes the pinned set under `pinPolicy=owner` (W3) and promotes drafts under
//! `agentWrites=provisional` (W2).

use std::collections::BTreeSet;

use rusqlite::Connection;

use crate::contract::{AgentWritesPolicy, ChangeOp, DomainError, ErrorCode, PinPolicy, Settings};
use crate::core::ledger::hash_memory_rev;
use crate::store::commit_memory::preimage_from_stored;
use crate::store::ledger::{SnapshotHeader, load_head_snapshot_tx};
use crate::store::ledger_sets::{
    IdSetKind, load_id_set_buckets, load_id_set_map, load_memory_rev, lookup_id_in_set_bucket,
};
use crate::store::settings_store::load_settings_tx;

/// Launch-bound facts the commit rules need besides the stored settings.
#[derive(Debug, Clone, Copy, Default)]
pub struct CommitPolicy {
    /// True only on the operator channel (D4); never set from request data.
    pub operator: bool,
}

fn restricts_pins(settings: &Settings, policy: CommitPolicy) -> bool {
    settings.pin_policy == PinPolicy::Owner && !policy.operator
}

/// Rejects a non-operator `memory.promote` under `agentWrites=provisional`. It judges the change
/// type alone, so a draft made earlier in the same commit cannot slip past.
fn enforce_promote_policy(
    settings: &Settings,
    changes: &[ChangeOp],
    policy: CommitPolicy,
) -> Result<(), DomainError> {
    let promotes = changes
        .iter()
        .any(|change| matches!(change, ChangeOp::MemoryPromote { .. }));
    if promotes && settings.agent_writes == AgentWritesPolicy::Provisional && !policy.operator {
        return Err(DomainError::new(
            ErrorCode::PermissionDenied,
            "agentWrites=provisional: only the owner promotes drafts (engram admin promote)",
        ));
    }
    Ok(())
}

/// The commit's pre-write permission check: the provisional promotion gate, then the pin rules.
/// Pin rules reject a commit that would set a pin, or put, pin or archive a pinned memory, or
/// restore a pinned archived one. `memory.touch`, `memory.outcome` and `memory.promote` keep pins.
/// Checking HEAD is enough: no change that passes can create a pin for a later one of the commit.
pub fn enforce_pin_policy(
    conn: &Connection,
    settings: &Settings,
    changes: &[ChangeOp],
    policy: CommitPolicy,
) -> Result<(), DomainError> {
    enforce_promote_policy(settings, changes, policy)?;
    if !restricts_pins(settings, policy) {
        return Ok(());
    }
    let head = load_head_snapshot_tx(conn)?;
    let active_kind = IdSetKind::ActiveMemory;
    let archived_kind = IdSetKind::ArchivedMemory;
    let active = load_id_set_buckets(conn, active_kind, &head.active_memory_set)?;
    let archived = load_id_set_buckets(conn, archived_kind, &head.archived_memory_set)?;
    for change in changes {
        // Exhaustive on purpose: a new change type must decide here whether it moves pins.
        let (id, sets_pin, kind, buckets) = match change {
            ChangeOp::MemoryPut { id, pinned, .. } | ChangeOp::MemoryPin { id, pinned } => {
                (id, *pinned, active_kind, &active)
            }
            ChangeOp::MemoryArchive { id } => (id, false, active_kind, &active),
            ChangeOp::MemoryRestore { id } => (id, false, archived_kind, &archived),
            ChangeOp::MemoryTouch { .. }
            | ChangeOp::MemoryOutcomeOp { .. }
            | ChangeOp::MemoryPromote { .. }
            | ChangeOp::TicketPut { .. }
            | ChangeOp::TicketPatch { .. }
            | ChangeOp::TicketArchive { .. }
            | ChangeOp::EdgeAdd { .. }
            | ChangeOp::EdgeRemove { .. } => continue,
        };
        let targets_pin = match lookup_id_in_set_bucket(conn, kind, buckets, id)? {
            Some(rev) => load_memory_rev(conn, &rev)?.pinned,
            None => false,
        };
        if sets_pin || targets_pin {
            return Err(DomainError::new(
                ErrorCode::PermissionDenied,
                format!(
                    "pinPolicy=owner: {id} is pinned or would become pinned; only the owner changes pins (engram admin pin)"
                ),
            ));
        }
    }
    Ok(())
}

/// Rejects a rollback whose target holds different pins than HEAD: another set of pinned ids, or
/// other content under one of them. A difference in `lastTouch` alone (a touch) is allowed.
pub fn enforce_rollback_pin_policy(
    conn: &Connection,
    head: &SnapshotHeader,
    target: &SnapshotHeader,
    policy: CommitPolicy,
) -> Result<(), DomainError> {
    if !restricts_pins(&load_settings_tx(conn)?, policy) {
        return Ok(());
    }
    let kind = IdSetKind::ActiveMemory;
    let (current, _) = load_id_set_map(conn, kind, &head.active_memory_set)?;
    let (restored, _) = load_id_set_map(conn, kind, &target.active_memory_set)?;
    let ids: BTreeSet<&String> = current.keys().chain(restored.keys()).collect();
    for id in ids {
        let (before, after) = (current.get(id), restored.get(id));
        if before != after && pinned_content(conn, before)? != pinned_content(conn, after)? {
            return Err(DomainError::new(
                ErrorCode::PermissionDenied,
                format!(
                    "pinPolicy=owner: rollback would change pinned memory {id}; only the owner changes pins"
                ),
            ));
        }
    }
    Ok(())
}

/// Hash of a pinned revision with `lastTouch` zeroed; `None` when absent or unpinned.
fn pinned_content(
    conn: &Connection,
    rev: Option<&[u8; 32]>,
) -> Result<Option<[u8; 32]>, DomainError> {
    let Some(rev) = rev else {
        return Ok(None);
    };
    let memory = load_memory_rev(conn, rev)?;
    Ok(memory
        .pinned
        .then(|| hash_memory_rev(&preimage_from_stored(&memory, false, 0))))
}
