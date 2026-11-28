//! v1.1 wire boundary validators for `ticket.patch`, `handoff`, and `handoff_save`.

use crate::contract::budget::{
    MAX_BUDGET_BYTES, MAX_BUDGET_TOKENS, count_tokens, encode_envelope_with_lf,
};
use crate::contract::cursor::{CursorPayload, encode_cursor};
use crate::contract::requests::{ChangeOp, HandoffArgs, HandoffSaveArgs};
use crate::contract::responses::{HandoffData, HandoffItem};
use crate::contract::types::{
    DEFAULT_HANDOFF_LIMIT, DomainError, EnvelopeOk, ErrorCode, ErrorDetails, StoryStatus,
    TicketKind, WIRE_VERSION, limits, parse_positive_decimal_id, validate_limit_with_default,
    validate_logical_id, validate_relative_path, validate_text, validate_uuid,
};

/// High-token placeholder 64-hex digest used to bound worst-case single-item read envelopes.
const WORST_CASE_HEX64: &str = "9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c5b4a39281706f5e4d3c2b1a0";

/// Validates `ChangeOp::TicketPut` field rules, priority bounds, and secret screening.
pub(super) fn validate_ticket_put(change: &ChangeOp) -> Result<(), DomainError> {
    let ChangeOp::TicketPut {
        id,
        kind,
        title,
        epic,
        status,
        priority,
        owner,
        acceptance,
    } = change
    else {
        return Ok(());
    };
    validate_logical_id(id, "ticket.id")?;
    validate_text(title, "ticket.title", limits::TITLE, false, true)?;
    match kind {
        TicketKind::Epic => {
            if epic.is_some()
                || status.is_some()
                || priority.is_some()
                || owner.is_some()
                || acceptance.is_some()
            {
                return Err(DomainError::new(
                    ErrorCode::InvalidInput,
                    "epics cannot carry epic, status, priority, owner, or acceptance",
                ));
            }
        }
        TicketKind::Story => {
            let epic_id = epic
                .as_deref()
                .ok_or_else(|| DomainError::new(ErrorCode::InvalidInput, "story requires epic"))?;
            validate_logical_id(epic_id, "ticket.epic")?;
            let st = status.ok_or_else(|| {
                DomainError::new(ErrorCode::InvalidInput, "story requires status")
            })?;
            let prio = priority.ok_or_else(|| {
                DomainError::new(ErrorCode::InvalidInput, "story requires priority")
            })?;
            if prio > 3 {
                return Err(DomainError::new(
                    ErrorCode::InvalidInput,
                    "story priority must be in 0..=3",
                ));
            }
            if let Some(own) = owner {
                validate_text(own, "ticket.owner", limits::SHORT_LABEL, false, true)?;
            }
            if let Some(acc) = acceptance {
                validate_text(acc, "ticket.acceptance", limits::ACCEPTANCE, true, true)?;
            }
            if st == StoryStatus::Doing && owner.is_none() {
                return Err(DomainError::new(
                    ErrorCode::InvalidTransition,
                    "doing story requires owner",
                ));
            }
            if st == StoryStatus::Done && acceptance.is_none() {
                return Err(DomainError::new(
                    ErrorCode::InvalidTransition,
                    "done story requires acceptance notes",
                ));
            }
        }
    }
    Ok(())
}

/// Maximum completed bullet entries in one handoff checkpoint.
pub const MAX_HANDOFF_COMPLETED: usize = 24;
/// Maximum next-step entries in one handoff checkpoint.
pub const MAX_HANDOFF_NEXT_STEPS: usize = 24;
/// Maximum touched file paths in one handoff checkpoint.
pub const MAX_HANDOFF_FILES: usize = 64;
/// Maximum open questions in one handoff checkpoint.
pub const MAX_HANDOFF_QUESTIONS: usize = 12;

/// Validates `ChangeOp::TicketPatch` field constraints and secret screening.
pub(super) fn validate_ticket_patch(change: &ChangeOp) -> Result<(), DomainError> {
    let ChangeOp::TicketPatch {
        id,
        title,
        status,
        priority,
        owner,
        acceptance,
    } = change
    else {
        return Ok(());
    };
    validate_logical_id(id, "ticket.id")?;
    if title.is_none()
        && status.is_none()
        && priority.is_none()
        && owner.is_none()
        && acceptance.is_none()
    {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            "ticket.patch requires at least one field to update",
        ));
    }
    if let Some(t) = title {
        validate_text(t, "ticket.title", limits::TITLE, false, true)?;
    }
    if let Some(prio) = priority
        && *prio > 3
    {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            "story priority must be in 0..=3",
        ));
    }
    if let Some(own) = owner {
        validate_text(own, "ticket.owner", limits::SHORT_LABEL, false, true)?;
    }
    if let Some(acc) = acceptance {
        validate_text(acc, "ticket.acceptance", limits::ACCEPTANCE, true, true)?;
    }
    Ok(())
}

/// Validates `handoff` read query arguments.
pub(super) fn validate_handoff(a: &HandoffArgs) -> Result<(), DomainError> {
    if let Some(id) = &a.id {
        parse_positive_decimal_id(id, "id")?;
        if a.story.is_some() || a.include_resolved || a.cursor.is_some() || a.limit.is_some() {
            return Err(DomainError::new(
                ErrorCode::InvalidInput,
                "handoff id cannot be combined with story, includeResolved, cursor, or limit",
            ));
        }
    }
    if let Some(st) = &a.story {
        validate_logical_id(st, "story")?;
    }
    validate_limit_with_default(a.limit, DEFAULT_HANDOFF_LIMIT)?;
    Ok(())
}

/// Validates `handoff_save` payload limits, path confinement grammar, and secret screening.
pub(super) fn validate_handoff_save(a: &mut HandoffSaveArgs) -> Result<(), DomainError> {
    a.request_id = validate_uuid(&a.request_id, "requestId")?;
    if let Some(st) = &a.story {
        validate_logical_id(st, "handoff.story")?;
    }
    if let Some(br) = &a.branch {
        validate_text(br, "handoff.branch", limits::SESSION_FIELD, false, true)?;
    }
    if let Some(sess) = &a.session {
        validate_text(sess, "handoff.session", limits::SESSION_FIELD, false, true)?;
    }
    if let Some(h) = &a.harness {
        validate_text(h, "handoff.harness", limits::SHORT_LABEL, false, true)?;
    }
    if let Some(m) = &a.model {
        validate_text(m, "handoff.model", limits::SESSION_FIELD, false, true)?;
    }
    validate_text(
        &a.summary,
        "handoff.summary",
        limits::HANDOFF_SUMMARY,
        true,
        true,
    )?;
    validate_bounded_list(
        &a.completed,
        MAX_HANDOFF_COMPLETED,
        "handoff.completed",
        limits::HANDOFF_ITEM,
    )?;
    validate_bounded_list(
        &a.next_steps,
        MAX_HANDOFF_NEXT_STEPS,
        "handoff.nextSteps",
        limits::HANDOFF_ITEM,
    )?;
    if a.touched_files.len() > MAX_HANDOFF_FILES {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            format!("handoff.touchedFiles exceeds limit of {MAX_HANDOFF_FILES}"),
        ));
    }
    for path in &a.touched_files {
        validate_relative_path(path, "handoff.touchedFiles")?;
    }
    validate_bounded_list(
        &a.open_questions,
        MAX_HANDOFF_QUESTIONS,
        "handoff.openQuestions",
        limits::HANDOFF_ITEM,
    )?;
    if let Some(ver) = &a.verification {
        validate_text(
            ver,
            "handoff.verification",
            limits::HANDOFF_VERIFICATION,
            true,
            true,
        )?;
    }
    if let Some(notes) = &a.notes {
        validate_text(notes, "handoff.notes", limits::HANDOFF_NOTES, true, true)?;
    }
    if let Some(sup) = &a.supersedes_id {
        parse_positive_decimal_id(sup, "handoff.supersedesId")?;
    }
    Ok(())
}

fn validate_bounded_list(
    items: &[String],
    max_items: usize,
    field: &str,
    max_item_bytes: usize,
) -> Result<(), DomainError> {
    if items.len() > max_items {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            format!("{field} exceeds limit of {max_items}"),
        ));
    }
    for item in items {
        validate_text(item, field, max_item_bytes, false, true)?;
    }
    Ok(())
}

/// Rejects any `handoff_save` whose worst-case single-item read envelope (accounting for
/// `resolvedAt`, max decimal IDs, paging cursor, and arbitrary future 64-hex hashes) exceeds
/// `MAX_BUDGET_TOKENS` or `MAX_BUDGET_BYTES` so an unreadable checkpoint is never persisted.
pub fn validate_handoff_readable_within_server_max(
    args: &HandoffSaveArgs,
) -> Result<(), DomainError> {
    let max_id = i64::MAX.to_string();
    let worst_cursor = encode_cursor(&CursorPayload {
        v: 1,
        op: "handoff".to_owned(),
        filter_hash: "ffffffffffffffff".to_owned(),
        snapshot: None,
        as_of: None,
        incarnation: None,
        generation: None,
        epoch: Some(i64::MAX),
        key: max_id.clone(),
    })
    .map_err(|_| DomainError::new(ErrorCode::InternalError, "cursor encode failed"))?;
    let hex_headroom = 64usize.saturating_sub(count_tokens(WORST_CASE_HEX64)) * 2;
    let mut worst_tokens = 0usize;
    let mut worst_bytes = 0usize;
    for drifted in [false, true] {
        let item = worst_case_handoff_item(args, &max_id, drifted);
        let env = EnvelopeOk {
            v: WIRE_VERSION,
            ok: true,
            data: HandoffData {
                head: WORST_CASE_HEX64.to_owned(),
                epoch: max_id.clone(),
                items: vec![item],
                next_cursor: Some(worst_cursor.clone()),
            },
            truncated: true,
        };
        let (_, meas) = encode_envelope_with_lf(&env)
            .map_err(|_| DomainError::new(ErrorCode::InternalError, "handoff encode failed"))?;
        worst_tokens = worst_tokens.max(meas.tokens.saturating_add(hex_headroom));
        worst_bytes = worst_bytes.max(meas.bytes);
    }
    if worst_tokens > MAX_BUDGET_TOKENS || worst_bytes > MAX_BUDGET_BYTES {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            format!(
                "handoff exceeds maximum readable single-item envelope ({MAX_BUDGET_TOKENS} tokens / {MAX_BUDGET_BYTES} bytes)"
            ),
        )
        .with_details(ErrorDetails {
            needed_tokens: Some(worst_tokens),
            needed_bytes: Some(worst_bytes),
            ..ErrorDetails::default()
        }));
    }
    Ok(())
}

fn worst_case_handoff_item(args: &HandoffSaveArgs, max_id: &str, drifted: bool) -> HandoffItem {
    HandoffItem {
        handoff_id: max_id.to_owned(),
        created_at: "2099-12-31T23:59:59Z".to_owned(),
        snapshot: WORST_CASE_HEX64.to_owned(),
        snapshot_drifted: drifted,
        epoch: max_id.to_owned(),
        story: args.story.clone(),
        branch: args.branch.clone(),
        session: args.session.clone(),
        harness: args.harness.clone(),
        model: args.model.clone(),
        token_count: args.token_count,
        summary: args.summary.clone(),
        completed: args.completed.clone(),
        next_steps: args.next_steps.clone(),
        touched_files: args.touched_files.clone(),
        open_questions: args.open_questions.clone(),
        verification: args.verification.clone(),
        notes: args.notes.clone(),
        supersedes_id: args.supersedes_id.clone(),
        resolved_at: Some("2099-12-31T23:59:59Z".to_owned()),
    }
}
