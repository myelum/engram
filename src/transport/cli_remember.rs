//! CLI shorthand `engram remember`: validates inputs, resolves live evidence blobs and HEAD,
//! and dispatches a standard atomic `commit` request.

use std::path::Path;
use std::process::ExitCode;
use std::sync::Arc;

use uuid::Uuid;

use crate::app::{AppDispatcher, Capabilities, DispatchResult, SystemClock};
use crate::contract::{
    ChangeOp, CommitArgs, DomainError, ErrorCode, EvidenceRef, MemoryKind, OperationV1,
    RequestBudget, RequestV1, VerificationStatus, WIRE_VERSION, limits, validate_logical_id,
    validate_relative_path, validate_request, validate_text,
};
use crate::transport::cli_args::CliRememberArgs;
use crate::transport::cli_ops::{
    emit_domain_error, new_uuid_v4, read_bounded_memory_text_file, resolve_bound_paths,
    write_stdout,
};

/// One `evidence` pointer plus the seven `extraEvidence` slots of `memory.put`.
const MAX_EVIDENCE_POINTERS: usize = 8;

/// CLI shorthand `engram remember`: validates inputs, resolves live evidence blobs and HEAD when
/// omitted, and dispatches a standard atomic `commit` request.
pub(super) fn cmd_remember(
    root_arg: Option<&Path>,
    budget: RequestBudget,
    args: CliRememberArgs,
) -> ExitCode {
    match run_remember(root_arg, budget, args) {
        Ok(res) => {
            if write_stdout(&res.json_with_lf).is_err() {
                return ExitCode::from(ErrorCode::IoError.exit_code());
            }
            ExitCode::from(res.exit_code)
        }
        Err(err) => emit_domain_error(&err),
    }
}

fn run_remember(
    root_arg: Option<&Path>,
    budget: RequestBudget,
    args: CliRememberArgs,
) -> Result<DispatchResult, DomainError> {
    let kind: MemoryKind = args.kind.into();
    let body = match args.text_file {
        Some(path) => read_bounded_memory_text_file(&path)?,
        None => args.text.unwrap_or_default(),
    };
    validate_text(&args.title, "remember.title", limits::TITLE, false, true)?;
    validate_text(&body, "memory.text", limits::MEMORY_TEXT, true, true)?;
    let clean_tags = parse_remember_tags(&args.tags)?;
    let parsed_ev = parse_all_evidence_specs(&args.evidence)?;
    let id = match args.id {
        Some(explicit) => {
            validate_logical_id(&explicit, "memory.id")?;
            explicit
        }
        None => generate_memory_id(kind),
    };
    let request_id = args.request_id.unwrap_or_else(new_uuid_v4);

    let paths = resolve_bound_paths(root_arg)?;
    let mut dispatcher = AppDispatcher::open(paths, Capabilities::full(), Arc::new(SystemClock))?;
    let (primary_evidence, extra_evidence, verification_status) =
        resolve_remember_evidence(&dispatcher, &parsed_ev)?;
    let expect_head = match args.expect_head {
        Some(h) => h,
        None => dispatcher.head_hash()?,
    };
    let text = format_remember_text(&args.title, &body, &clean_tags);
    let message = args
        .message
        .unwrap_or_else(|| format!("remember {id}: {}", args.title));

    let req = validate_request(RequestV1 {
        v: WIRE_VERSION,
        op: OperationV1::Commit(CommitArgs {
            expect_head,
            request_id,
            message,
            actor: None,
            changes: vec![ChangeOp::MemoryPut {
                id,
                kind,
                text,
                pinned: args.pin,
                story: args.story,
                origin: "agent".to_owned(),
                verification_status,
                evidence: primary_evidence,
                supersedes: Vec::new(),
                contradicts: Vec::new(),
                scope_paths: args.scope,
                title: Some(args.title),
                extra_evidence,
                draft: false,
                expires_at: None,
                session: None,
                predicate: None,
            }],
            release_claim: None,
            dry_run: false,
        }),
        budget,
    })?;
    Ok(dispatcher.dispatch(req))
}

fn generate_memory_id(kind: MemoryKind) -> String {
    let prefix = match kind {
        MemoryKind::Finding => "F",
        MemoryKind::Decision => "DEC",
        MemoryKind::Invariant => "INV",
        MemoryKind::Blocker => "BLK",
        MemoryKind::File => "FILE",
        MemoryKind::DeadEnd => "DE",
    };
    let raw = Uuid::new_v4().simple().to_string();
    format!("{prefix}-{}", &raw[..8])
}

fn parse_remember_tags(raw_tags: &[String]) -> Result<Vec<String>, DomainError> {
    let mut clean = Vec::with_capacity(raw_tags.len());
    for raw in raw_tags {
        let tag = raw.trim();
        if tag.is_empty() {
            return Err(DomainError::new(
                ErrorCode::InvalidInput,
                "remember --tags entries must be non-empty",
            ));
        }
        validate_text(tag, "remember.tags", limits::SHORT_LABEL, false, true)?;
        clean.push(tag.to_owned());
    }
    Ok(clean)
}

fn parse_all_evidence_specs(raw_specs: &[String]) -> Result<Vec<(String, u32, u32)>, DomainError> {
    if raw_specs.len() > MAX_EVIDENCE_POINTERS {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            format!("at most {MAX_EVIDENCE_POINTERS} --evidence pointers"),
        ));
    }
    let mut parsed = Vec::with_capacity(raw_specs.len());
    for raw in raw_specs {
        parsed.push(parse_evidence_spec(raw)?);
    }
    Ok(parsed)
}

fn parse_evidence_spec(raw: &str) -> Result<(String, u32, u32), DomainError> {
    let Some((path, span)) = raw.rsplit_once(':') else {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            "evidence must use PATH:START-END format",
        ));
    };
    validate_relative_path(path, "evidence.path")?;
    let Some((start_s, end_s)) = span.split_once('-') else {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            "evidence line range must use START-END format",
        ));
    };
    let start = parse_positive_line_number(start_s)?;
    let end = parse_positive_line_number(end_s)?;
    if end < start {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            "evidence line range must satisfy start <= end",
        ));
    }
    Ok((path.to_owned(), start, end))
}

fn parse_positive_line_number(raw: &str) -> Result<u32, DomainError> {
    if raw.is_empty() || !raw.bytes().all(|b| b.is_ascii_digit()) {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            "evidence line numbers must be positive base-10 integers",
        ));
    }
    let val: u32 = raw.parse().map_err(|_| {
        DomainError::new(ErrorCode::InvalidInput, "evidence line number out of range")
    })?;
    if val == 0 {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            "evidence line numbers must be >= 1",
        ));
    }
    Ok(val)
}

/// Resolves every spec against live bytes: the first becomes `evidence`, the rest
/// `extraEvidence`, each carrying its line span.
fn resolve_remember_evidence(
    dispatcher: &AppDispatcher,
    specs: &[(String, u32, u32)],
) -> Result<(Option<EvidenceRef>, Vec<EvidenceRef>, VerificationStatus), DomainError> {
    let mut primary = None;
    let mut extras = Vec::new();
    for (path, start, end) in specs {
        let mut ev = dispatcher.source().resolve_evidence(path, *start, *end)?;
        ev.first_line = Some(*start);
        ev.last_line = Some(*end);
        if primary.is_none() {
            primary = Some(ev);
        } else {
            extras.push(ev);
        }
    }
    let status = if primary.is_some() {
        VerificationStatus::Verified
    } else {
        VerificationStatus::Unverified
    };
    Ok((primary, extras, status))
}

fn format_remember_text(title: &str, body: &str, tags: &[String]) -> String {
    let mut out = format!("{title}\n{body}");
    if !tags.is_empty() {
        out.push_str("\n[tags: ");
        out.push_str(&tags.join(", "));
        out.push(']');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::parse_evidence_spec;
    use crate::contract::ErrorCode;

    #[test]
    fn parse_evidence_spec_parses_valid_path_and_range() {
        let (path, start, end) = parse_evidence_spec("src/lib.rs:12-34").unwrap();
        assert_eq!(path, "src/lib.rs");
        assert_eq!(start, 12);
        assert_eq!(end, 34);
    }

    #[test]
    fn parse_evidence_spec_uses_last_colon_for_span_split() {
        let err = parse_evidence_spec("docs/notes:v2.md:12-34").unwrap_err();
        assert_eq!(err.code, ErrorCode::InvalidInput);
        assert!(
            err.message.contains("evidence.path"),
            "expected path validation error, got: {}",
            err.message
        );
    }

    #[test]
    fn parse_evidence_spec_rejects_inverted_range() {
        let err = parse_evidence_spec("src/lib.rs:20-10").unwrap_err();
        assert_eq!(err.code, ErrorCode::InvalidInput);
    }
}
