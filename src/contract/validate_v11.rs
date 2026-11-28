//! v1.1 wire boundary validators for `ticket.patch`, `handoff`, and `handoff_save`.

use crate::contract::requests::{ChangeOp, HandoffArgs, HandoffSaveArgs};
use crate::contract::types::{
    DEFAULT_HANDOFF_LIMIT, DomainError, ErrorCode, StoryStatus, TicketKind, limits,
    parse_positive_decimal_id, validate_limit_with_default, validate_logical_id,
    validate_relative_path, validate_text, validate_uuid,
};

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
pub const MAX_HANDOFF_COMPLETED: usize = 8;
/// Maximum next-step entries in one handoff checkpoint.
pub const MAX_HANDOFF_NEXT_STEPS: usize = 8;
/// Maximum touched file paths in one handoff checkpoint.
pub const MAX_HANDOFF_FILES: usize = 16;
/// Maximum open questions in one handoff checkpoint.
pub const MAX_HANDOFF_QUESTIONS: usize = 6;
/// Maximum UTF-8 bytes for `handoff.verification`.
pub const MAX_HANDOFF_VERIFICATION_BYTES: usize = 256;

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
        limits::TEXT_OR_MESSAGE,
        true,
        true,
    )?;
    validate_bounded_list(
        &a.completed,
        MAX_HANDOFF_COMPLETED,
        "handoff.completed",
        limits::TITLE,
    )?;
    validate_bounded_list(
        &a.next_steps,
        MAX_HANDOFF_NEXT_STEPS,
        "handoff.nextSteps",
        limits::TITLE,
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
        limits::TITLE,
    )?;
    if let Some(ver) = &a.verification {
        validate_text(
            ver,
            "handoff.verification",
            MAX_HANDOFF_VERIFICATION_BYTES,
            false,
            true,
        )?;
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
