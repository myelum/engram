//! Command-line interface (`engram`): machine JSON `request`, named shorthands, `mcp`,
//! and operator commands (`ARCHITECTURE.md:25, 59, 73`).

use std::process::ExitCode;
use std::sync::Arc;

use clap::Parser;

use crate::app::{AppDispatcher, Capabilities, SystemClock};
use crate::contract::{
    ActivityArgs, BootArgs, BriefArgs, ClaimArgs, ClaimState, ClaimsArgs, CommitArgs, DecayArgs,
    DiffArgs, DomainError, ErrorCode, HandoffArgs, HandoffSaveArgs, HeartbeatArgs, HistoryArgs,
    IndexArgs, InspectArgs, InspectKind, InspectView, LeaseMode, MemorySearchArgs, MemorySetStatus,
    OperationV1, OutlineArgs, ReadyArgs, RecallArgs, ReleaseArgs, ReleaseClaimSpec, RequestBudget,
    RequestV1, ResumeArgs, RollbackArgs, WIRE_VERSION, decode_and_validate_request,
    validate_request,
};
use crate::store::{ProjectPaths, is_data_dir_read_only};
use crate::transport::cli_args::{
    Cli, CliClaimState, CliInspectKind, CliInspectView, CliLeaseMode, CliMemStatus, Command,
};
use crate::transport::cli_ops::{
    cmd_backup, cmd_check, cmd_init, cmd_mcp, cmd_migrate, cmd_restore, cmd_revoke, cmd_status,
    emit_domain_error, new_uuid_v4, parse_cli_handoff_checks, read_bounded_notes_file,
    read_bounded_notes_stdin, read_bounded_stdin, read_commit_changes_stdin,
    read_handoff_save_stdin, resolve_bound_paths, write_stdout,
};
use crate::transport::cli_remember::cmd_remember;

/// Runs the `engram` CLI and returns the stable process exit code (`0, 2, 3, 4, 5`).
pub fn run() -> ExitCode {
    let cli = match Cli::try_parse() {
        Ok(c) => c,
        Err(err) => {
            if matches!(
                err.kind(),
                clap::error::ErrorKind::DisplayHelp | clap::error::ErrorKind::DisplayVersion
            ) {
                let _ = err.print();
                return ExitCode::SUCCESS;
            }
            return emit_domain_error(&DomainError::new(
                ErrorCode::InvalidInput,
                format_cli_parse_error(&err),
            ));
        }
    };

    match cli.command {
        Command::Init => reject_ro_or(cli.read_only, || cmd_init(cli.root)),
        Command::Status => cmd_status(cli.root.as_deref(), cli.read_only),
        Command::Check => {
            if cli.read_only {
                return emit_domain_error(&DomainError::new(
                    ErrorCode::PermissionDenied,
                    "check requires read-write access for SQLite FTS5 integrity-check; omit --read-only",
                ));
            }
            cmd_check(cli.root.as_deref())
        }
        Command::Backup { out } => cmd_backup(cli.root.as_deref(), &out, cli.read_only),
        Command::Restore { from, dest_dir } => {
            reject_ro_or(cli.read_only, || cmd_restore(&from, &dest_dir))
        }
        Command::Migrate { backup_dir } => reject_ro_or(cli.read_only, || {
            cmd_migrate(cli.root.as_deref(), &backup_dir)
        }),
        Command::Revoke {
            story,
            expect_claim,
            confirm,
        } => reject_ro_or(cli.read_only, || {
            cmd_revoke(cli.root.as_deref(), &story, &expect_claim, confirm)
        }),
        Command::Mcp {
            allow_cache_refresh,
            allow_write,
        } => {
            if cli.read_only && (allow_cache_refresh || allow_write) {
                return emit_domain_error(&DomainError::new(
                    ErrorCode::InvalidInput,
                    "--read-only conflicts with --allow-cache-refresh / --allow-write",
                ));
            }
            cmd_mcp(cli.root.as_deref(), allow_cache_refresh, allow_write)
        }
        Command::Remember(args) => reject_ro_or(cli.read_only, || {
            cmd_remember(
                cli.root.as_deref(),
                RequestBudget {
                    tokens: cli.budget,
                    bytes: cli.budget_bytes,
                },
                *args,
            )
        }),
        other => run_v1_request_command(
            cli.root.as_deref(),
            cli.budget,
            cli.budget_bytes,
            cli.read_only,
            other,
        ),
    }
}

fn format_cli_parse_error(err: &clap::Error) -> String {
    let raw = err.to_string();
    let first = raw
        .lines()
        .find(|l| !l.trim().is_empty())
        .map_or("invalid CLI arguments", str::trim);
    let clean: String = first
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(160)
        .collect();
    if clean.is_empty() || crate::contract::detect_secret(&clean).is_some() {
        "invalid CLI arguments".to_owned()
    } else {
        clean
    }
}

fn reject_ro_or<F: FnOnce() -> ExitCode>(read_only: bool, f: F) -> ExitCode {
    if read_only {
        return emit_domain_error(&DomainError::new(
            ErrorCode::PermissionDenied,
            "mutating operator command is disabled under --read-only",
        ));
    }
    f()
}

fn run_v1_request_command(
    root: Option<&std::path::Path>,
    budget_tokens: Option<usize>,
    budget_bytes: Option<usize>,
    read_only: bool,
    command: Command,
) -> ExitCode {
    let req = match build_request_v1(command, budget_tokens, budget_bytes) {
        Ok(r) => r,
        Err(err) => return emit_domain_error(&err),
    };
    let paths = match resolve_bound_paths(root) {
        Ok(p) => p,
        Err(err) => return emit_domain_error(&err),
    };
    let mut dispatcher = match open_dispatcher(paths, read_only, &req.op) {
        Ok(d) => d,
        Err(err) => return emit_domain_error(&err),
    };
    let res = dispatcher.dispatch(req);
    if write_stdout(&res.json_with_lf).is_err() {
        return ExitCode::from(ErrorCode::IoError.exit_code());
    }
    ExitCode::from(res.exit_code)
}

/// Opens the dispatcher. A read op on a read-only data directory falls back to read-only
/// capabilities, as if `--read-only` were passed; writes and cache refresh keep failing.
fn open_dispatcher(
    paths: ProjectPaths,
    read_only: bool,
    op: &OperationV1,
) -> Result<AppDispatcher, DomainError> {
    if read_only {
        return AppDispatcher::open(paths, Capabilities::read_only(), Arc::new(SystemClock));
    }
    match AppDispatcher::open(paths.clone(), Capabilities::full(), Arc::new(SystemClock)) {
        Err(err)
            if is_data_dir_read_only(&err)
                && !op.requires_write()
                && !op.requires_cache_refresh() =>
        {
            AppDispatcher::open(paths, Capabilities::read_only(), Arc::new(SystemClock))
        }
        other => other,
    }
}

fn build_request_v1(
    command: Command,
    budget_tokens: Option<usize>,
    budget_bytes: Option<usize>,
) -> Result<RequestV1, DomainError> {
    if matches!(command, Command::Request) {
        if budget_tokens.is_some() || budget_bytes.is_some() {
            return Err(DomainError::new(
                ErrorCode::InvalidInput,
                "engram request reads budget from stdin JSON; omit --budget / --budget-bytes",
            ));
        }
        let bytes = read_bounded_stdin()?;
        return decode_and_validate_request(&bytes);
    }
    let op = command_to_operation(command)?;
    validate_request(RequestV1 {
        v: WIRE_VERSION,
        op,
        budget: RequestBudget {
            tokens: budget_tokens,
            bytes: budget_bytes,
        },
    })
}

fn command_to_operation(command: Command) -> Result<OperationV1, DomainError> {
    match command {
        Command::Resume { .. } | Command::Brief { .. } => map_story_cmd(command),
        Command::Boot { .. }
        | Command::MemorySearch { .. }
        | Command::Decay { .. }
        | Command::Ready { .. } => map_ledger_read_cmd(command),
        Command::Recall { .. }
        | Command::Outline { .. }
        | Command::Index { .. }
        | Command::Commit { .. }
        | Command::Rollback { .. } => map_source_and_write_cmd(command),
        _ => map_history_and_lease_cmd(command),
    }
}

fn map_story_cmd(command: Command) -> Result<OperationV1, DomainError> {
    match command {
        Command::Resume {
            story,
            snapshot,
            as_of,
        } => Ok(OperationV1::Resume(ResumeArgs {
            story,
            snapshot,
            as_of,
        })),
        Command::Brief {
            story,
            snapshot,
            as_of,
            markdown,
        } => Ok(OperationV1::Brief(BriefArgs {
            story,
            snapshot,
            as_of,
            markdown,
        })),
        _ => Err(DomainError::new(
            ErrorCode::InternalError,
            "unexpected command",
        )),
    }
}

fn map_ledger_read_cmd(command: Command) -> Result<OperationV1, DomainError> {
    match command {
        Command::Boot {
            snapshot,
            as_of,
            story,
            epic,
        } => Ok(OperationV1::Boot(BootArgs {
            snapshot,
            as_of,
            story,
            epic,
        })),
        Command::MemorySearch {
            query_pos,
            query_flag,
            snapshot,
            kind,
            story,
            path,
            status,
            limit,
            cursor,
        } => Ok(OperationV1::MemorySearch(MemorySearchArgs {
            query: query_pos.or(query_flag).unwrap_or_default(),
            snapshot,
            kind: kind.map(Into::into),
            story,
            path,
            status: match status {
                CliMemStatus::Active => MemorySetStatus::Active,
                CliMemStatus::Archived => MemorySetStatus::Archived,
            },
            limit,
            cursor,
        })),
        Command::Decay {
            snapshot,
            as_of,
            kind,
            limit,
            cursor,
        } => Ok(OperationV1::Decay(DecayArgs {
            snapshot,
            as_of,
            kind: kind.map(Into::into),
            limit,
            cursor,
        })),
        Command::Ready {
            snapshot,
            epic,
            depth,
            limit,
            cursor,
        } => Ok(OperationV1::Ready(ReadyArgs {
            snapshot,
            epic,
            depth,
            limit,
            cursor,
        })),
        _ => Err(DomainError::new(
            ErrorCode::InternalError,
            "unexpected command",
        )),
    }
}

fn map_source_and_write_cmd(command: Command) -> Result<OperationV1, DomainError> {
    match command {
        Command::Recall {
            query_pos,
            query_flag,
            path,
            include_calls,
            limit,
            cursor,
        } => Ok(OperationV1::Recall(RecallArgs {
            query: query_pos.or(query_flag).unwrap_or_default(),
            path,
            include_calls,
            limit,
            cursor,
        })),
        Command::Outline {
            path_pos,
            path_flag,
            include_calls,
            limit,
            cursor,
        } => Ok(OperationV1::Outline(OutlineArgs {
            path: path_pos.or(path_flag).unwrap_or_default(),
            include_calls,
            limit,
            cursor,
        })),
        Command::Index {
            path_pos,
            path_flag,
            cursor,
            all,
        } => Ok(OperationV1::Index(IndexArgs {
            path: path_pos.or(path_flag),
            cursor,
            all,
        })),
        Command::Commit {
            message,
            expect_head,
            request_id,
            actor,
            empty,
            dry_run,
            release_story,
            release_claim_id,
            release_run,
        } => build_commit_op(
            message,
            expect_head,
            match request_id {
                Some(id) => id,
                None if dry_run => String::new(),
                None => new_uuid_v4(),
            },
            actor,
            (empty, dry_run),
            (release_story, release_claim_id, release_run),
        ),
        Command::Rollback {
            expect_head,
            request_id,
            target,
            actor,
        } => Ok(OperationV1::Rollback(RollbackArgs {
            expect_head,
            request_id,
            target,
            actor,
        })),
        _ => Err(DomainError::new(
            ErrorCode::InternalError,
            "unexpected command",
        )),
    }
}

fn map_history_and_lease_cmd(command: Command) -> Result<OperationV1, DomainError> {
    match command {
        Command::History {
            snapshot,
            limit,
            cursor,
        } => Ok(OperationV1::History(HistoryArgs {
            snapshot,
            limit,
            cursor,
        })),
        Command::Diff {
            from,
            to,
            limit,
            cursor,
        } => Ok(OperationV1::Diff(DiffArgs {
            from,
            to,
            limit,
            cursor,
        })),
        Command::Claim {
            story,
            request_id,
            run,
            turn,
            session,
            harness,
            model,
            lease_mode,
        } => Ok(OperationV1::Claim(ClaimArgs {
            story,
            request_id: request_id.unwrap_or_else(new_uuid_v4),
            run,
            turn,
            session,
            harness,
            model,
            lease_mode: match lease_mode {
                CliLeaseMode::Timer => LeaseMode::Timer,
                CliLeaseMode::Event => LeaseMode::Event,
            },
        })),
        Command::Heartbeat {
            story,
            claim_id,
            run,
            beat_seq,
            model,
        } => Ok(OperationV1::Heartbeat(HeartbeatArgs {
            story,
            claim_id,
            run,
            beat_seq,
            model,
        })),
        other => map_release_and_inspect_cmd(other),
    }
}

fn map_release_and_inspect_cmd(command: Command) -> Result<OperationV1, DomainError> {
    match command {
        Command::Release {
            story,
            claim_id,
            run,
            request_id,
        } => Ok(OperationV1::Release(ReleaseArgs {
            story,
            claim_id,
            run,
            request_id: request_id.unwrap_or_else(new_uuid_v4),
        })),
        Command::Claims {
            story,
            state,
            limit,
            cursor,
        } => Ok(OperationV1::Claims(ClaimsArgs {
            story,
            state: state.map(|s| match s {
                CliClaimState::Active => ClaimState::Active,
                CliClaimState::Stale => ClaimState::Stale,
            }),
            limit,
            cursor,
        })),
        Command::Activity {
            after_event_id,
            story,
            limit,
        } => Ok(OperationV1::Activity(ActivityArgs {
            after_event_id,
            story,
            limit,
        })),
        Command::Inspect {
            kind,
            id,
            snapshot,
            verify_evidence,
            view,
        } => Ok(OperationV1::Inspect(InspectArgs {
            snapshot,
            kind: match kind {
                CliInspectKind::Memory => InspectKind::Memory,
                CliInspectKind::Ticket | CliInspectKind::Story | CliInspectKind::Epic => {
                    InspectKind::Ticket
                }
            },
            id,
            verify_evidence,
            view: match view {
                CliInspectView::Default => InspectView::Default,
                CliInspectView::Story => InspectView::Story,
            },
        })),
        other => map_handoff_cmd(other),
    }
}

fn map_handoff_cmd(command: Command) -> Result<OperationV1, DomainError> {
    match command {
        Command::Handoff {
            id,
            story,
            include_resolved,
            limit,
            cursor,
        } => Ok(OperationV1::Handoff(HandoffArgs {
            id,
            story,
            include_resolved,
            limit,
            cursor,
        })),
        Command::HandoffSave(args) => {
            if args.stdin {
                return Ok(OperationV1::HandoffSave(Box::new(
                    read_handoff_save_stdin()?
                )));
            }
            let resolved_notes = if args.notes_stdin {
                Some(read_bounded_notes_stdin()?)
            } else {
                match args.notes_file {
                    Some(path) => Some(read_bounded_notes_file(&path)?),
                    None => args.notes,
                }
            };
            let checks = parse_cli_handoff_checks(&args.check, args.checks_json.as_deref())?;
            Ok(OperationV1::HandoffSave(Box::new(HandoffSaveArgs {
                request_id: args.request_id.unwrap_or_else(new_uuid_v4),
                story: args.story,
                branch: args.branch,
                session: args.session,
                harness: args.harness,
                model: args.model,
                token_count: args.token_count,
                summary: args.summary.unwrap_or_default(),
                completed: args.completed,
                next_steps: args.next_step,
                touched_files: args.file,
                open_questions: args.open_question,
                verification: args.verification,
                notes: resolved_notes,
                git_head: None,
                tracked_files: Vec::new(),
                checks,
                supersedes_id: args.supersedes_id,
            })))
        }
        _ => Err(DomainError::new(
            ErrorCode::InternalError,
            "unexpected command variant",
        )),
    }
}

fn build_commit_op(
    message: String,
    expect_head: String,
    request_id: String,
    actor: Option<String>,
    flags: (bool, bool),
    release: (Option<String>, Option<String>, Option<String>),
) -> Result<OperationV1, DomainError> {
    let (empty, dry_run) = flags;
    let release_claim = match release {
        (None, None, None) => None,
        (Some(story), Some(claim_id), Some(run)) => Some(ReleaseClaimSpec {
            story,
            claim_id,
            run,
        }),
        _ => {
            return Err(DomainError::new(
                ErrorCode::InvalidInput,
                "release-story, release-claim-id, and release-run must be passed together",
            ));
        }
    };
    let changes = read_commit_changes_stdin(empty)?;
    Ok(OperationV1::Commit(CommitArgs {
        expect_head,
        request_id,
        message,
        actor,
        changes,
        release_claim,
        dry_run,
    }))
}
