//! Per-operation validators: memory puts, rollback and history reads, leases, and inspect.

use crate::contract::fields::validate_path;
use crate::contract::requests::{
    ActivityArgs, ChangeOp, ClaimArgs, ClaimsArgs, CommitArgs, DiffArgs, HeartbeatArgs,
    HistoryArgs, InspectArgs, ReleaseArgs, ReleaseClaimSpec, RollbackArgs,
};
use crate::contract::types::{
    DomainError, ErrorCode, EvidenceRef, InspectKind, InspectView, MAX_CHANGES_PER_COMMIT,
    MAX_MEMORY_LINKS, MemoryKind, limits, parse_nonneg_decimal_id, parse_positive_decimal_id,
    validate_evidence_span, validate_limit, validate_logical_id, validate_relative_path,
    validate_sha256_hex, validate_tagged_blob, validate_text, validate_uuid,
};
use crate::contract::validate_v11::{validate_ticket_patch, validate_ticket_put};

/// Validates `commit` args, each change, and the optional claim release.
pub(super) fn validate_commit(a: &mut CommitArgs) -> Result<(), DomainError> {
    validate_sha256_hex(&a.expect_head, "expectHead")?;
    if !a.dry_run || !a.request_id.is_empty() {
        a.request_id = validate_uuid(&a.request_id, "requestId")?;
    }
    validate_text(&a.message, "message", limits::COMMIT_MESSAGE, false, true)?;
    if let Some(actor) = &a.actor {
        validate_text(actor, "actor", limits::SHORT_LABEL, false, true)?;
    }
    if a.changes.len() > MAX_CHANGES_PER_COMMIT {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            format!("commit changes exceed limit of {MAX_CHANGES_PER_COMMIT}"),
        ));
    }
    for change in &a.changes {
        validate_change_op(change)?;
    }
    if let Some(rc) = &mut a.release_claim {
        validate_release_claim_spec(rc)?;
    }
    Ok(())
}

/// Validates a `releaseClaim` block and canonicalizes `run`.
pub(super) fn validate_release_claim_spec(rc: &mut ReleaseClaimSpec) -> Result<(), DomainError> {
    validate_logical_id(&rc.story, "releaseClaim.story")?;
    parse_positive_decimal_id(&rc.claim_id, "releaseClaim.claimId")?;
    rc.run = validate_uuid(&rc.run, "releaseClaim.run")?;
    Ok(())
}

/// Validates one commit change according to its type.
pub(super) fn validate_change_op(change: &ChangeOp) -> Result<(), DomainError> {
    match change {
        ChangeOp::MemoryPut { .. } => validate_memory_put(change),
        ChangeOp::MemoryTouch { id }
        | ChangeOp::MemoryArchive { id }
        | ChangeOp::MemoryRestore { id }
        | ChangeOp::TicketArchive { id } => validate_logical_id(id, "id"),
        ChangeOp::TicketPut { .. } => validate_ticket_put(change),
        ChangeOp::TicketPatch { .. } => validate_ticket_patch(change),
        ChangeOp::EdgeAdd { story, requires } | ChangeOp::EdgeRemove { story, requires } => {
            validate_logical_id(story, "edge.story")?;
            validate_logical_id(requires, "edge.requires")?;
            if story == requires {
                return Err(DomainError::new(
                    ErrorCode::CycleDetected,
                    "self-edge is forbidden",
                ));
            }
            Ok(())
        }
    }
}

/// Validates `memory.put` fields, scope paths, evidence, and revision links.
pub(super) fn validate_memory_put(change: &ChangeOp) -> Result<(), DomainError> {
    let ChangeOp::MemoryPut {
        id,
        kind,
        text,
        story,
        origin,
        evidence,
        supersedes,
        contradicts,
        scope_paths,
        ..
    } = change
    else {
        return Ok(());
    };
    validate_logical_id(id, "memory.id")?;
    validate_text(text, "memory.text", limits::MEMORY_TEXT, true, true)?;
    validate_text(origin, "memory.origin", limits::SHORT_LABEL, false, true)?;
    if let Some(st) = story {
        validate_logical_id(st, "memory.story")?;
    }
    if scope_paths.len() > 16 {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            "memory.scopePaths exceeds limit of 16 entries",
        ));
    }
    for sp in scope_paths {
        let trimmed = sp.trim_end_matches('/');
        validate_relative_path(trimmed, "memory.scopePaths")?;
    }
    if *kind == MemoryKind::File && evidence.is_none() {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            "memory kind 'file' requires evidence",
        ));
    }
    if let Some(ev) = evidence {
        validate_evidence(ev)?;
    }
    if supersedes.len() + contradicts.len() > MAX_MEMORY_LINKS {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            format!("supersedes + contradicts exceeds {MAX_MEMORY_LINKS} links"),
        ));
    }
    for rev in supersedes {
        validate_sha256_hex(rev, "memory.supersedes")?;
    }
    for rev in contradicts {
        validate_sha256_hex(rev, "memory.contradicts")?;
    }
    Ok(())
}

/// Evidence pointer rules for wire input, secret screening included.
fn validate_evidence(ev: &EvidenceRef) -> Result<(), DomainError> {
    check_evidence(ev, true)
}

/// Integrity rules for a stored pointer. Never screens for secrets: a stricter detector must
/// not turn old rows into `Corrupt`.
pub(crate) fn validate_stored_evidence(ev: &EvidenceRef) -> Result<(), DomainError> {
    check_evidence(ev, false)
}

fn check_evidence(ev: &EvidenceRef, screen_secrets: bool) -> Result<(), DomainError> {
    validate_path(&ev.path, "evidence.path", screen_secrets)?;
    if let Some(sym) = &ev.symbol {
        let max = limits::SYMBOL_NAME;
        validate_text(sym, "evidence.symbol", max, false, screen_secrets)?;
    }
    validate_tagged_blob(&ev.blob, "evidence.blob")?;
    validate_evidence_span(ev.first_line, ev.last_line, ev.span_hash.as_deref())?;
    Ok(())
}

/// Validates `rollback` args and canonicalizes `requestId`.
pub(super) fn validate_rollback(a: &mut RollbackArgs) -> Result<(), DomainError> {
    validate_sha256_hex(&a.expect_head, "expectHead")?;
    a.request_id = validate_uuid(&a.request_id, "requestId")?;
    validate_sha256_hex(&a.target, "target")?;
    if let Some(actor) = &a.actor {
        validate_text(actor, "actor", limits::SHORT_LABEL, false, true)?;
    }
    Ok(())
}

/// Validates `history` read args.
pub(super) fn validate_history(a: &HistoryArgs) -> Result<(), DomainError> {
    if let Some(s) = &a.snapshot {
        validate_sha256_hex(s, "snapshot")?;
    }
    validate_limit(a.limit)?;
    Ok(())
}

/// Validates `diff` read args.
pub(super) fn validate_diff(a: &DiffArgs) -> Result<(), DomainError> {
    validate_sha256_hex(&a.from, "from")?;
    validate_sha256_hex(&a.to, "to")?;
    validate_limit(a.limit)?;
    Ok(())
}

/// Validates `claim` args and canonicalizes its UUIDs.
pub(super) fn validate_claim(a: &mut ClaimArgs) -> Result<(), DomainError> {
    validate_logical_id(&a.story, "story")?;
    a.request_id = validate_uuid(&a.request_id, "requestId")?;
    a.run = validate_uuid(&a.run, "run")?;
    validate_text(&a.turn, "turn", limits::SESSION_FIELD, false, true)?;
    validate_text(&a.session, "session", limits::SESSION_FIELD, false, true)?;
    validate_text(&a.harness, "harness", limits::SHORT_LABEL, false, true)?;
    validate_text(&a.model, "model", limits::SESSION_FIELD, false, true)?;
    Ok(())
}

/// Validates `heartbeat` args and canonicalizes `run`.
pub(super) fn validate_heartbeat(a: &mut HeartbeatArgs) -> Result<(), DomainError> {
    validate_logical_id(&a.story, "story")?;
    parse_positive_decimal_id(&a.claim_id, "claimId")?;
    a.run = validate_uuid(&a.run, "run")?;
    if a.beat_seq == 0 {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            "beatSeq must be >= 1",
        ));
    }
    if let Some(model) = &a.model {
        validate_text(model, "model", limits::SESSION_FIELD, false, true)?;
    }
    Ok(())
}

/// Validates `release` args and canonicalizes its UUIDs.
pub(super) fn validate_release(a: &mut ReleaseArgs) -> Result<(), DomainError> {
    validate_logical_id(&a.story, "story")?;
    parse_positive_decimal_id(&a.claim_id, "claimId")?;
    a.run = validate_uuid(&a.run, "run")?;
    a.request_id = validate_uuid(&a.request_id, "requestId")?;
    Ok(())
}

/// Validates `claims` read args.
pub(super) fn validate_claims(a: &ClaimsArgs) -> Result<(), DomainError> {
    if let Some(st) = &a.story {
        validate_logical_id(st, "story")?;
    }
    validate_limit(a.limit)?;
    Ok(())
}

/// Validates `activity` read args.
pub(super) fn validate_activity(a: &ActivityArgs) -> Result<(), DomainError> {
    if let Some(after) = &a.after_event_id {
        parse_nonneg_decimal_id(after, "afterEventId")?;
    }
    if let Some(st) = &a.story {
        validate_logical_id(st, "story")?;
    }
    validate_limit(a.limit)?;
    Ok(())
}

/// Validates `inspect` args, including the view and kind pairing.
pub(super) fn validate_inspect(a: &InspectArgs) -> Result<(), DomainError> {
    if let Some(s) = &a.snapshot {
        validate_sha256_hex(s, "snapshot")?;
    }
    validate_logical_id(&a.id, "id")?;
    if a.view == InspectView::Story && a.kind != InspectKind::Ticket {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            "inspect view:'story' requires kind:'ticket'",
        ));
    }
    Ok(())
}
