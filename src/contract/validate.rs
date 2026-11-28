//! Strict wire request decoding and boundary validation for all 17 v1 operations.

use std::collections::BTreeMap;

use crate::contract::json::{
    CanonicalValue, StrictJsonError, canonical_to_serde_value, parse_strict_json,
};
use crate::contract::requests::{
    ActivityArgs, BootArgs, ChangeOp, ClaimArgs, ClaimsArgs, CommitArgs, DecayArgs, DiffArgs,
    HeartbeatArgs, HistoryArgs, IndexArgs, InspectArgs, MemorySearchArgs, OperationV1, OutlineArgs,
    ReadyArgs, RecallArgs, ReleaseArgs, ReleaseClaimSpec, RequestBudget, RequestV1, RollbackArgs,
};
use crate::contract::types::{
    DomainError, ErrorCode, EvidenceRef, InspectKind, InspectView, MAX_CHANGES_PER_COMMIT,
    MAX_MEMORY_LINKS, MemoryKind, StoryStatus, TicketKind, WIRE_VERSION, limits,
    parse_nonneg_decimal_id, parse_positive_decimal_id, parse_utc_timestamp, validate_limit,
    validate_logical_id, validate_relative_path, validate_sha256_hex, validate_tagged_blob,
    validate_text, validate_uuid,
};

/// Decodes raw UTF-8 JSON bytes into a strictly validated `RequestV1`.
pub fn decode_and_validate_request(bytes: &[u8]) -> Result<RequestV1, DomainError> {
    let ast = parse_strict_json(bytes).map_err(map_json_err)?;
    decode_canonical_request(ast)
}

/// Decodes a validated `CanonicalValue` object from MCP `tools/call` (`{args, budget?}`)
/// combined with the operation name derived from the tool name.
pub fn decode_mcp_tool_call(
    op_name: &str,
    arguments: CanonicalValue,
) -> Result<RequestV1, DomainError> {
    let CanonicalValue::Object(mut obj) = arguments else {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            "MCP tool arguments must be a JSON object",
        ));
    };
    let args_val = obj
        .remove("args")
        .unwrap_or_else(|| CanonicalValue::Object(BTreeMap::new()));
    let budget_val = obj.remove("budget");
    if !obj.is_empty() {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            "unknown field in MCP tool arguments (expected only args and optional budget)",
        ));
    }
    let budget = decode_budget(budget_val)?;
    let op = decode_operation(op_name, args_val)?;
    let req = RequestV1 {
        v: WIRE_VERSION,
        op,
        budget,
    };
    validate_request(req)
}

fn decode_canonical_request(ast: CanonicalValue) -> Result<RequestV1, DomainError> {
    let CanonicalValue::Object(mut obj) = ast else {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            "request must be a JSON object",
        ));
    };
    let v_val = obj
        .remove("v")
        .ok_or_else(|| DomainError::new(ErrorCode::InvalidInput, "missing required field: v"))?;
    let CanonicalValue::Int(v_num) = v_val else {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            "field v must be an integer",
        ));
    };
    if v_num != i64::from(WIRE_VERSION) {
        return Err(DomainError::new(
            ErrorCode::UnsupportedVersion,
            format!("unsupported wire version {v_num}; expected {WIRE_VERSION}"),
        ));
    }
    let op_val = obj
        .remove("op")
        .ok_or_else(|| DomainError::new(ErrorCode::InvalidInput, "missing required field: op"))?;
    let CanonicalValue::String(op_name) = op_val else {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            "field op must be a string",
        ));
    };
    let args_val = obj
        .remove("args")
        .unwrap_or_else(|| CanonicalValue::Object(BTreeMap::new()));
    let budget_val = obj.remove("budget");
    if !obj.is_empty() {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            "unknown top-level request field",
        ));
    }
    let budget = decode_budget(budget_val)?;
    let op = decode_operation(&op_name, args_val)?;
    let req = RequestV1 {
        v: WIRE_VERSION,
        op,
        budget,
    };
    validate_request(req)
}

fn decode_budget(budget_val: Option<CanonicalValue>) -> Result<RequestBudget, DomainError> {
    let Some(val) = budget_val else {
        return Ok(RequestBudget::default());
    };
    let bad = || {
        DomainError::new(
            ErrorCode::BudgetTooSmall,
            "Minimum budget is 128 tokens and 512 bytes.",
        )
    };
    let CanonicalValue::Object(mut map) = val else {
        return Err(bad());
    };
    let parse_dim = |v: Option<CanonicalValue>| -> Result<Option<usize>, DomainError> {
        match v {
            None => Ok(None),
            Some(CanonicalValue::Int(n)) if n >= 0 => {
                Ok(Some(usize::try_from(n).unwrap_or(usize::MAX)))
            }
            _ => Err(bad()),
        }
    };
    let tokens = parse_dim(map.remove("tokens"))?;
    let bytes = parse_dim(map.remove("bytes"))?;
    if !map.is_empty() {
        return Err(bad());
    }
    Ok(RequestBudget { tokens, bytes })
}

fn decode_operation(op_name: &str, args_val: CanonicalValue) -> Result<OperationV1, DomainError> {
    let CanonicalValue::Object(ref map) = args_val else {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            "field args must be a JSON object",
        ));
    };
    if op_name == "commit" {
        validate_commit_nested_shapes(map)?;
    }
    let sv = canonical_to_serde_value(&args_val);
    match op_name {
        "boot" => Ok(OperationV1::Boot(parse_args::<BootArgs>(sv, "boot")?)),
        "memory_search" => Ok(OperationV1::MemorySearch(parse_args::<MemorySearchArgs>(
            sv,
            "memory_search",
        )?)),
        "decay" => Ok(OperationV1::Decay(parse_args::<DecayArgs>(sv, "decay")?)),
        "ready" => Ok(OperationV1::Ready(parse_args::<ReadyArgs>(sv, "ready")?)),
        "recall" => Ok(OperationV1::Recall(parse_args::<RecallArgs>(sv, "recall")?)),
        "outline" => Ok(OperationV1::Outline(parse_args::<OutlineArgs>(
            sv, "outline",
        )?)),
        "index" => Ok(OperationV1::Index(parse_args::<IndexArgs>(sv, "index")?)),
        "commit" => Ok(OperationV1::Commit(parse_args::<CommitArgs>(sv, "commit")?)),
        "rollback" => Ok(OperationV1::Rollback(parse_args::<RollbackArgs>(
            sv, "rollback",
        )?)),
        "history" => Ok(OperationV1::History(parse_args::<HistoryArgs>(
            sv, "history",
        )?)),
        "diff" => Ok(OperationV1::Diff(parse_args::<DiffArgs>(sv, "diff")?)),
        "claim" => Ok(OperationV1::Claim(parse_args::<ClaimArgs>(sv, "claim")?)),
        "heartbeat" => Ok(OperationV1::Heartbeat(parse_args::<HeartbeatArgs>(
            sv,
            "heartbeat",
        )?)),
        "release" => Ok(OperationV1::Release(parse_args::<ReleaseArgs>(
            sv, "release",
        )?)),
        "claims" => Ok(OperationV1::Claims(parse_args::<ClaimsArgs>(sv, "claims")?)),
        "activity" => Ok(OperationV1::Activity(parse_args::<ActivityArgs>(
            sv, "activity",
        )?)),
        "inspect" => Ok(OperationV1::Inspect(parse_args::<InspectArgs>(
            sv, "inspect",
        )?)),
        _ => Err(DomainError::new(
            ErrorCode::InvalidInput,
            "unknown operation name",
        )),
    }
}

fn validate_commit_nested_shapes(
    map: &std::collections::BTreeMap<String, CanonicalValue>,
) -> Result<(), DomainError> {
    let is_obj_or_null =
        |v: &CanonicalValue| matches!(v, CanonicalValue::Object(_) | CanonicalValue::Null);
    if map.get("releaseClaim").is_some_and(|v| !is_obj_or_null(v)) {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            "releaseClaim must be an object",
        ));
    }
    if let Some(CanonicalValue::Array(items)) = map.get("changes") {
        for item in items {
            let CanonicalValue::Object(cm) = item else {
                return Err(DomainError::new(
                    ErrorCode::InvalidInput,
                    "each change must be an object",
                ));
            };
            if cm.get("evidence").is_some_and(|v| !is_obj_or_null(v)) {
                return Err(DomainError::new(
                    ErrorCode::InvalidInput,
                    "evidence must be an object",
                ));
            }
        }
    }
    Ok(())
}

fn parse_args<T: serde::de::DeserializeOwned>(
    sv: serde_json::Value,
    op_name: &str,
) -> Result<T, DomainError> {
    serde_json::from_value(sv).map_err(|_| {
        DomainError::new(
            ErrorCode::InvalidInput,
            format!("invalid or unknown fields in {op_name} args"),
        )
    })
}

fn map_json_err(err: StrictJsonError) -> DomainError {
    let msg = match err {
        StrictJsonError::TooLarge => "input payload exceeds 64 KiB limit".to_owned(),
        StrictJsonError::DepthExceeded => "JSON nesting depth exceeds 12".to_owned(),
        StrictJsonError::DuplicateKey(_) => "duplicate JSON key rejected".to_owned(),
        StrictJsonError::InvalidNumber => "non-integer or out-of-range JSON number".to_owned(),
        StrictJsonError::Syntax(_) => "malformed JSON request".to_owned(),
    };
    DomainError::new(ErrorCode::InvalidInput, msg)
}

/// Validates every field grammar, length cap, enum constraint, and secret-screening rule on a `RequestV1`.
pub fn validate_request(mut req: RequestV1) -> Result<RequestV1, DomainError> {
    if req.v != WIRE_VERSION {
        return Err(DomainError::new(
            ErrorCode::UnsupportedVersion,
            format!("unsupported wire version {}", req.v),
        ));
    }
    match &mut req.op {
        OperationV1::Boot(a) => validate_boot(a)?,
        OperationV1::MemorySearch(a) => validate_memory_search(a)?,
        OperationV1::Decay(a) => validate_decay(a)?,
        OperationV1::Ready(a) => validate_ready(a)?,
        OperationV1::Recall(a) => validate_recall(a)?,
        OperationV1::Outline(a) => validate_outline(a)?,
        OperationV1::Index(a) => validate_index(a)?,
        OperationV1::Commit(a) => validate_commit(a)?,
        OperationV1::Rollback(a) => validate_rollback(a)?,
        OperationV1::History(a) => validate_history(a)?,
        OperationV1::Diff(a) => validate_diff(a)?,
        OperationV1::Claim(a) => validate_claim(a)?,
        OperationV1::Heartbeat(a) => validate_heartbeat(a)?,
        OperationV1::Release(a) => validate_release(a)?,
        OperationV1::Claims(a) => validate_claims(a)?,
        OperationV1::Activity(a) => validate_activity(a)?,
        OperationV1::Inspect(a) => validate_inspect(a)?,
    }
    Ok(req)
}

fn validate_boot(a: &BootArgs) -> Result<(), DomainError> {
    if let Some(s) = &a.snapshot {
        validate_sha256_hex(s, "snapshot")?;
    }
    if let Some(t) = &a.as_of {
        parse_utc_timestamp(t, "asOf")?;
    }
    if a.story.is_some() && a.epic.is_some() {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            "boot story and epic filters are mutually exclusive",
        ));
    }
    if let Some(id) = &a.story {
        validate_logical_id(id, "story")?;
    }
    if let Some(id) = &a.epic {
        validate_logical_id(id, "epic")?;
    }
    Ok(())
}

fn validate_memory_search(a: &MemorySearchArgs) -> Result<(), DomainError> {
    validate_text(&a.query, "query", limits::QUERY, false, false)?;
    if let Some(s) = &a.snapshot {
        validate_sha256_hex(s, "snapshot")?;
    }
    if let Some(st) = &a.story {
        validate_logical_id(st, "story")?;
    }
    if let Some(p) = &a.path {
        validate_relative_path(p, "path")?;
    }
    validate_limit(a.limit)?;
    Ok(())
}

fn validate_decay(a: &DecayArgs) -> Result<(), DomainError> {
    if let Some(s) = &a.snapshot {
        validate_sha256_hex(s, "snapshot")?;
    }
    if let Some(t) = &a.as_of {
        parse_utc_timestamp(t, "asOf")?;
    }
    validate_limit(a.limit)?;
    Ok(())
}

fn validate_ready(a: &ReadyArgs) -> Result<(), DomainError> {
    if let Some(s) = &a.snapshot {
        validate_sha256_hex(s, "snapshot")?;
    }
    if let Some(e) = &a.epic {
        validate_logical_id(e, "epic")?;
    }
    if let Some(d) = a.depth
        && d > 2
    {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            "ready depth must be in 0..=2",
        ));
    }
    validate_limit(a.limit)?;
    Ok(())
}

fn validate_recall(a: &RecallArgs) -> Result<(), DomainError> {
    validate_text(&a.query, "query", limits::QUERY, false, false)?;
    if let Some(p) = &a.path {
        validate_relative_path(p, "path")?;
    }
    validate_limit(a.limit)?;
    Ok(())
}

fn validate_outline(a: &OutlineArgs) -> Result<(), DomainError> {
    validate_relative_path(&a.path, "path")?;
    validate_limit(a.limit)?;
    Ok(())
}

fn validate_index(a: &IndexArgs) -> Result<(), DomainError> {
    if let Some(p) = &a.path {
        validate_relative_path(p, "path")?;
    }
    Ok(())
}

fn validate_commit(a: &mut CommitArgs) -> Result<(), DomainError> {
    validate_sha256_hex(&a.expect_head, "expectHead")?;
    a.request_id = validate_uuid(&a.request_id, "requestId")?;
    validate_text(&a.message, "message", limits::TEXT_OR_MESSAGE, false, true)?;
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

fn validate_release_claim_spec(rc: &mut ReleaseClaimSpec) -> Result<(), DomainError> {
    validate_logical_id(&rc.story, "releaseClaim.story")?;
    parse_positive_decimal_id(&rc.claim_id, "releaseClaim.claimId")?;
    rc.run = validate_uuid(&rc.run, "releaseClaim.run")?;
    Ok(())
}

fn validate_change_op(change: &ChangeOp) -> Result<(), DomainError> {
    match change {
        ChangeOp::MemoryPut { .. } => validate_memory_put(change),
        ChangeOp::MemoryTouch { id }
        | ChangeOp::MemoryArchive { id }
        | ChangeOp::MemoryRestore { id }
        | ChangeOp::TicketArchive { id } => validate_logical_id(id, "id"),
        ChangeOp::TicketPut { .. } => validate_ticket_put(change),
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

fn validate_memory_put(change: &ChangeOp) -> Result<(), DomainError> {
    let ChangeOp::MemoryPut {
        id,
        kind,
        text,
        story,
        origin,
        evidence,
        supersedes,
        contradicts,
        ..
    } = change
    else {
        return Ok(());
    };
    validate_logical_id(id, "memory.id")?;
    validate_text(text, "memory.text", limits::TEXT_OR_MESSAGE, true, true)?;
    validate_text(origin, "memory.origin", limits::SHORT_LABEL, false, true)?;
    if let Some(st) = story {
        validate_logical_id(st, "memory.story")?;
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

fn validate_ticket_put(change: &ChangeOp) -> Result<(), DomainError> {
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

fn validate_evidence(ev: &EvidenceRef) -> Result<(), DomainError> {
    validate_relative_path(&ev.path, "evidence.path")?;
    if let Some(sym) = &ev.symbol {
        validate_text(sym, "evidence.symbol", limits::SYMBOL_NAME, false, true)?;
    }
    validate_tagged_blob(&ev.blob, "evidence.blob")?;
    Ok(())
}

fn validate_rollback(a: &mut RollbackArgs) -> Result<(), DomainError> {
    validate_sha256_hex(&a.expect_head, "expectHead")?;
    a.request_id = validate_uuid(&a.request_id, "requestId")?;
    validate_sha256_hex(&a.target, "target")?;
    if let Some(actor) = &a.actor {
        validate_text(actor, "actor", limits::SHORT_LABEL, false, true)?;
    }
    Ok(())
}

fn validate_history(a: &HistoryArgs) -> Result<(), DomainError> {
    if let Some(s) = &a.snapshot {
        validate_sha256_hex(s, "snapshot")?;
    }
    validate_limit(a.limit)?;
    Ok(())
}

fn validate_diff(a: &DiffArgs) -> Result<(), DomainError> {
    validate_sha256_hex(&a.from, "from")?;
    validate_sha256_hex(&a.to, "to")?;
    validate_limit(a.limit)?;
    Ok(())
}

fn validate_claim(a: &mut ClaimArgs) -> Result<(), DomainError> {
    validate_logical_id(&a.story, "story")?;
    a.request_id = validate_uuid(&a.request_id, "requestId")?;
    a.run = validate_uuid(&a.run, "run")?;
    validate_text(&a.turn, "turn", limits::SESSION_FIELD, false, true)?;
    validate_text(&a.session, "session", limits::SESSION_FIELD, false, true)?;
    validate_text(&a.harness, "harness", limits::SHORT_LABEL, false, true)?;
    validate_text(&a.model, "model", limits::SESSION_FIELD, false, true)?;
    Ok(())
}

fn validate_heartbeat(a: &mut HeartbeatArgs) -> Result<(), DomainError> {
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

fn validate_release(a: &mut ReleaseArgs) -> Result<(), DomainError> {
    validate_logical_id(&a.story, "story")?;
    parse_positive_decimal_id(&a.claim_id, "claimId")?;
    a.run = validate_uuid(&a.run, "run")?;
    a.request_id = validate_uuid(&a.request_id, "requestId")?;
    Ok(())
}

fn validate_claims(a: &ClaimsArgs) -> Result<(), DomainError> {
    if let Some(st) = &a.story {
        validate_logical_id(st, "story")?;
    }
    validate_limit(a.limit)?;
    Ok(())
}

fn validate_activity(a: &ActivityArgs) -> Result<(), DomainError> {
    if let Some(after) = &a.after_event_id {
        parse_nonneg_decimal_id(after, "afterEventId")?;
    }
    if let Some(st) = &a.story {
        validate_logical_id(st, "story")?;
    }
    validate_limit(a.limit)?;
    Ok(())
}

fn validate_inspect(a: &InspectArgs) -> Result<(), DomainError> {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_valid_boot_and_rejects_unknown_fields_and_duplicates() {
        let ok = br#"{"v":1,"op":"boot","args":{"asOf":"2026-11-26T12:00:00Z"},"budget":{"tokens":500,"bytes":2048}}"#;
        let req = decode_and_validate_request(ok).unwrap();
        assert_eq!(req.op.op_name(), "boot");

        let dup = br#"{"v":1,"op":"boot","args":{"story":"S1","story":"S2"}}"#;
        assert_eq!(
            decode_and_validate_request(dup).unwrap_err().code,
            ErrorCode::InvalidInput
        );

        let extra = br#"{"v":1,"op":"boot","args":{"bogus":1}}"#;
        assert_eq!(
            decode_and_validate_request(extra).unwrap_err().code,
            ErrorCode::InvalidInput
        );

        let mutex = br#"{"v":1,"op":"boot","args":{"story":"S1","epic":"E1"}}"#;
        assert_eq!(
            decode_and_validate_request(mutex).unwrap_err().code,
            ErrorCode::InvalidInput
        );
    }

    #[test]
    fn rejects_secret_in_memory_put_and_requires_evidence_for_file_kind() {
        let head = "0".repeat(64);
        let secret_req = format!(
            r#"{{"v":1,"op":"commit","args":{{"expectHead":"{head}","requestId":"550e8400-e29b-41d4-a716-446655440000","message":"add","changes":[{{"type":"memory.put","id":"D1","kind":"decision","text":"ghp_0123456789abcdef0123456789abcdef0123"}}]}}}}"#
        );
        assert_eq!(
            decode_and_validate_request(secret_req.as_bytes())
                .unwrap_err()
                .code,
            ErrorCode::SecretBlocked
        );

        let file_missing_ev = format!(
            r#"{{"v":1,"op":"commit","args":{{"expectHead":"{head}","requestId":"550e8400-e29b-41d4-a716-446655440000","message":"add","changes":[{{"type":"memory.put","id":"F1","kind":"file","text":"src/main.rs"}}]}}}}"#
        );
        assert_eq!(
            decode_and_validate_request(file_missing_ev.as_bytes())
                .unwrap_err()
                .code,
            ErrorCode::InvalidInput
        );
    }
}
