//! Atomic ledger write transactions (`commit` and `rollback`) and snapshot row insertion.

use std::path::Path;

use rusqlite::{Transaction, params};

use crate::contract::{
    CommitArgs, CommitData, DomainError, EffectiveBudget, ErrorCode, ErrorDetails,
    ReleaseClaimSpec, RollbackArgs, RollbackData,
};
use crate::core::activity::validate_fenced_release;
use crate::core::ledger::{SnapshotPreimage, hash_changes, hash_snapshot};
use crate::store::activity_store::{
    delete_claim_head_tx, load_claim_head_tx, revoke_ineligible_claims_tx,
};
use crate::store::ledger::{
    SnapshotHeader, enforce_storage_cap, load_current_epoch_tx, load_head_snapshot_tx,
    load_snapshot_by_hash_tx, lookup_request_receipt, preflight_envelope, save_request_receipt,
    verify_receipt_fits,
};
use crate::store::ledger_commit::apply_commit_changes;

fn check_expected_head_tx(
    tx: &Transaction<'_>,
    expect_head: &str,
    conflict_msg: &str,
) -> Result<(SnapshotHeader, String), DomainError> {
    let head = load_head_snapshot_tx(tx)?;
    let head_hex = hex::encode(head.hash);
    if head_hex != expect_head {
        return Err(
            DomainError::new(ErrorCode::Conflict, conflict_msg).with_details(ErrorDetails {
                current_head: Some(head_hex),
                ..ErrorDetails::default()
            }),
        );
    }
    Ok((head, head_hex))
}

/// Runs the atomic 5-step `commit` transaction (replay, CAS + lease check, CoW apply,
/// lease updates, receipt preflight and persistence).
#[expect(
    clippy::too_many_arguments,
    reason = "single atomic commit transaction helper taking transaction inputs"
)]
pub(crate) fn execute_commit_tx(
    tx: &Transaction<'_>,
    args: &CommitArgs,
    actor: &str,
    req_digest: &[u8; 32],
    project_id: &str,
    ledger_path: &Path,
    now_secs: i64,
    budget: EffectiveBudget,
) -> Result<String, DomainError> {
    if let Some(replayed) = lookup_request_receipt(tx, &args.request_id, req_digest)? {
        return verify_receipt_fits(&replayed, budget);
    }
    enforce_storage_cap(tx, ledger_path)?;

    let (head, head_hex) =
        check_expected_head_tx(tx, &args.expect_head, "Read HEAD and reapply the change.")?;
    let epoch = load_current_epoch_tx(tx)?;
    if let Some(rc) = &args.release_claim {
        let claim_id: i64 = rc.claim_id.parse().unwrap_or(0);
        let live = load_claim_head_tx(tx, epoch, &rc.story)?;
        validate_fenced_release(live.as_ref(), claim_id, &rc.run, now_secs)?;
    }

    let applied = apply_commit_changes(tx, &head, &args.changes, now_secs)?;
    let changes_digest = hash_changes(&args.changes);
    let next_seq = head.seq.saturating_add(1);
    let snap_hash = hash_snapshot(&SnapshotPreimage {
        project_id: project_id.to_owned(),
        seq: next_seq,
        parent: Some(head.hash),
        restored_from: None,
        active_memory_set: applied.active_root,
        archived_memory_set: applied.archived_root,
        ticket_set: applied.ticket_root,
        edge_set: applied.edge_root,
        changes_digest,
        message: args.message.clone(),
        actor: actor.to_owned(),
        at: now_secs,
    });
    insert_snapshot_row(
        tx,
        &snap_hash,
        next_seq,
        Some(&head.hash),
        None,
        now_secs,
        actor,
        &args.message,
        (
            &applied.active_root,
            &applied.archived_root,
            &applied.ticket_root,
            &applied.edge_root,
        ),
        &changes_digest,
    )?;
    tx.execute(
        "INSERT INTO activity_events (kind, at, snapshot, epoch) VALUES ('snapshot', ?1, ?2, ?3)",
        params![now_secs, snap_hash.as_slice(), epoch],
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed appending snapshot event"))?;

    let released_event_id = match &args.release_claim {
        Some(rc) => release_claim_in_commit_tx(tx, rc, epoch, &snap_hash, now_secs)?,
        None => None,
    };
    revoke_ineligible_claims_tx(
        tx,
        epoch,
        &snap_hash,
        now_secs,
        &applied.tickets,
        &applied.blocked_stories,
    )?;

    let receipt_data = CommitData {
        snapshot: hex::encode(snap_hash),
        parent: head_hex,
        released_event_id: released_event_id.map(|id| id.to_string()),
    };
    let encoded = preflight_envelope(&receipt_data, budget)?;
    save_request_receipt(
        tx,
        &args.request_id,
        req_digest,
        "commit",
        Some(&snap_hash),
        released_event_id,
        &encoded,
        now_secs,
    )?;
    Ok(encoded)
}

/// Runs the atomic `rollback` transaction: appends a child copying `target`'s 4 set roots,
/// advances `current_epoch`, clears live `claim_heads`, and logs one `rollback` event.
#[expect(
    clippy::too_many_arguments,
    reason = "single atomic rollback transaction helper taking transaction inputs"
)]
pub(crate) fn execute_rollback_tx(
    tx: &Transaction<'_>,
    args: &RollbackArgs,
    actor: &str,
    req_digest: &[u8; 32],
    project_id: &str,
    ledger_path: &Path,
    target_hash: &[u8; 32],
    now_secs: i64,
    budget: EffectiveBudget,
) -> Result<String, DomainError> {
    if let Some(replayed) = lookup_request_receipt(tx, &args.request_id, req_digest)? {
        return verify_receipt_fits(&replayed, budget);
    }
    enforce_storage_cap(tx, ledger_path)?;

    let (head, head_hex) =
        check_expected_head_tx(tx, &args.expect_head, "Read HEAD and reapply rollback.")?;
    let target = load_snapshot_by_hash_tx(tx, target_hash)?.ok_or_else(|| {
        DomainError::new(ErrorCode::NotFound, "rollback target snapshot not found")
    })?;

    let changes_digest = hash_changes(&[]);
    let next_seq = head.seq.saturating_add(1);
    let message = format!("rollback to {}", &args.target[..12]);
    let snap_hash = hash_snapshot(&SnapshotPreimage {
        project_id: project_id.to_owned(),
        seq: next_seq,
        parent: Some(head.hash),
        restored_from: Some(target.hash),
        active_memory_set: target.active_memory_set,
        archived_memory_set: target.archived_memory_set,
        ticket_set: target.ticket_set,
        edge_set: target.edge_set,
        changes_digest,
        message: message.clone(),
        actor: actor.to_owned(),
        at: now_secs,
    });
    insert_snapshot_row(
        tx,
        &snap_hash,
        next_seq,
        Some(&head.hash),
        Some(&target.hash),
        now_secs,
        actor,
        &message,
        (
            &target.active_memory_set,
            &target.archived_memory_set,
            &target.ticket_set,
            &target.edge_set,
        ),
        &changes_digest,
    )?;

    let new_epoch = load_current_epoch_tx(tx)?.saturating_add(1);
    tx.execute(
        "UPDATE lease_state SET current_epoch = ?1 WHERE singleton = 1",
        params![new_epoch],
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed bumping lease epoch"))?;
    tx.execute("DELETE FROM claim_heads", [])
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed clearing claim_heads"))?;
    tx.execute(
        "INSERT INTO activity_events (kind, at, snapshot, epoch) VALUES ('rollback', ?1, ?2, ?3)",
        params![now_secs, snap_hash.as_slice(), new_epoch],
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed recording rollback event"))?;

    let data = RollbackData {
        snapshot: hex::encode(snap_hash),
        parent: head_hex,
        restored_from: args.target.clone(),
    };
    let encoded = preflight_envelope(&data, budget)?;
    save_request_receipt(
        tx,
        &args.request_id,
        req_digest,
        "rollback",
        Some(&snap_hash),
        None,
        &encoded,
        now_secs,
    )?;
    Ok(encoded)
}

fn release_claim_in_commit_tx(
    tx: &Transaction<'_>,
    rc: &ReleaseClaimSpec,
    epoch: i64,
    snap_hash: &[u8; 32],
    now_secs: i64,
) -> Result<Option<i64>, DomainError> {
    let claim_id: i64 = rc.claim_id.parse().unwrap_or(0);
    let Some(row) = load_claim_head_tx(tx, epoch, &rc.story)? else {
        return Ok(None);
    };
    tx.execute(
        "INSERT INTO activity_events (
            kind, at, snapshot, story, epoch, claim_id, run, turn, session, harness, model, worktree
         ) VALUES ('released', ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        params![
            now_secs,
            snap_hash.as_slice(),
            rc.story,
            epoch,
            claim_id,
            row.run,
            row.turn,
            row.session,
            row.harness,
            row.model,
            row.worktree,
        ],
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed appending released event"))?;
    let event_id = tx.last_insert_rowid();
    delete_claim_head_tx(tx, epoch, &rc.story)?;
    Ok(Some(event_id))
}

/// Inserts one immutable row into `snapshots`.
#[expect(
    clippy::too_many_arguments,
    reason = "single INSERT statement binding all columns of snapshots table"
)]
pub(crate) fn insert_snapshot_row(
    tx: &Transaction<'_>,
    snap_hash: &[u8; 32],
    seq: i64,
    parent: Option<&[u8; 32]>,
    restored_from: Option<&[u8; 32]>,
    at: i64,
    actor: &str,
    message: &str,
    sets: (&[u8; 32], &[u8; 32], &[u8; 32], &[u8; 32]),
    changes_digest: &[u8; 32],
) -> Result<(), DomainError> {
    tx.execute(
        "INSERT INTO snapshots (
            hash, seq, parent, restored_from, at, actor, message,
            active_memory_set, archived_memory_set, ticket_set, edge_set, changes_digest
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        params![
            snap_hash.as_slice(),
            seq,
            parent.map(|h| h.as_slice()),
            restored_from.map(|h| h.as_slice()),
            at,
            actor,
            message,
            sets.0.as_slice(),
            sets.1.as_slice(),
            sets.2.as_slice(),
            sets.3.as_slice(),
            changes_digest.as_slice(),
        ],
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed inserting snapshot"))?;
    Ok(())
}
