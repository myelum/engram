//! Maps parsed `engram` subcommands and their stdin payloads into `OperationV1`.

use crate::contract::{
    ActivityArgs, BootArgs, BriefArgs, ClaimArgs, ClaimState, ClaimsArgs, CommitArgs, DecayArgs,
    DiffArgs, DomainError, ErrorCode, HandoffArgs, HandoffResolveArgs, HandoffSaveArgs,
    HeartbeatArgs, HistoryArgs, ImpactArgs, IndexArgs, InspectArgs, InspectKind, InspectView,
    LeaseMode, MatchArgs, MemorySearchArgs, MemorySetStatus, OperationV1, OutlineArgs, ReadyArgs,
    RecallArgs, ReleaseArgs, ReleaseClaimSpec, ResumeArgs, RollbackArgs,
};
use crate::transport::cli_args::{
    CliBriefFormat, CliClaimState, CliInspectKind, CliInspectView, CliLeaseMode, CliMemStatus,
    Command,
};
use crate::transport::cli_ops::{
    new_uuid_v4, parse_cli_handoff_checks, read_bounded_notes_file, read_bounded_notes_stdin,
    read_commit_changes_stdin, read_handoff_save_stdin,
};

/// Converts one non-operator subcommand into its wire operation (reads stdin where flagged).
pub(super) fn command_to_operation(command: Command) -> Result<OperationV1, DomainError> {
    match command {
        Command::Resume { .. } | Command::Brief { .. } => map_story_cmd(command),
        Command::Boot { .. }
        | Command::MemorySearch { .. }
        | Command::Decay { .. }
        | Command::Ready { .. } => map_ledger_read_cmd(command),
        Command::Recall { .. } => map_recall_cmd(command),
        Command::Match { path, exclude } => Ok(OperationV1::Match(MatchArgs { path, exclude })),
        Command::Impact { paths } => Ok(OperationV1::Impact(ImpactArgs { paths })),
        Command::Outline { .. }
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
        other => map_brief_cmd(other),
    }
}

/// `brief` takes a task, a story or neither (the dirty tree); `--resume` turns a story into its
/// resume packet. `--format md` asks a story brief for its Markdown; the transport renders the
/// other two itself.
fn map_brief_cmd(command: Command) -> Result<OperationV1, DomainError> {
    let Command::Brief {
        task,
        story,
        snapshot,
        as_of,
        markdown,
        resume,
        format,
        commits,
    } = command
    else {
        return Err(DomainError::new(
            ErrorCode::InternalError,
            "unexpected command",
        ));
    };
    let md = format == CliBriefFormat::Md;
    let reject = |msg: &str| Err(DomainError::new(ErrorCode::InvalidInput, msg));
    if md && resume {
        return reject("format md does not apply to --resume");
    }
    if resume {
        // clap requires --story with --resume.
        return Ok(OperationV1::Resume(ResumeArgs {
            story: story.unwrap_or_default(),
            snapshot,
            as_of,
        }));
    }
    Ok(OperationV1::Brief(BriefArgs {
        markdown: markdown || (md && story.is_some()),
        story,
        snapshot,
        as_of,
        task,
        body: false,
        commits,
    }))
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

/// `recall` searches code symbols, or with `--memories` the ledger (the `memory_search` op).
/// Without a query, `recall --path P` is the outline of P (v1.6 FR1) and `recall --story S`
/// behaves like `brief --story S`; with a query and `--story S`, code recall searches S's files
/// first and `--memories` filters by S.
fn map_recall_cmd(command: Command) -> Result<OperationV1, DomainError> {
    let Command::Recall {
        query_pos,
        query_flag,
        path,
        include_calls,
        graph,
        body,
        limit,
        cursor,
        memories,
        kind,
        story,
    } = command
    else {
        return Err(DomainError::new(
            ErrorCode::InternalError,
            "unexpected command",
        ));
    };
    let Some(query) = query_pos.or(query_flag) else {
        if graph || body {
            return Err(DomainError::new(
                ErrorCode::InvalidInput,
                "--graph and --body need a query",
            ));
        }
        if let Some(path) = path {
            return Ok(OperationV1::Outline(OutlineArgs {
                path,
                include_calls,
                limit,
                cursor,
            }));
        }
        if cursor.is_some() {
            return Err(DomainError::new(
                ErrorCode::InvalidInput,
                "--cursor requires a query or --path",
            ));
        }
        if kind.is_some() {
            return Err(DomainError::new(
                ErrorCode::InvalidInput,
                "--kind requires a query",
            ));
        }
        // clap requires at least one of query, --path, or --story; here only --story is set.
        return Ok(OperationV1::Brief(BriefArgs {
            story,
            snapshot: None,
            as_of: None,
            markdown: false,
            task: None,
            body: false,
            commits: false,
        }));
    };
    Ok(if memories {
        // clap rejects `--path`, `--include-calls`, `--graph` and `--body` here, so none can be
        // dropped silently.
        OperationV1::MemorySearch(MemorySearchArgs {
            query,
            snapshot: None,
            kind: kind.map(Into::into),
            story,
            path: None,
            status: MemorySetStatus::Active,
            limit,
            cursor,
        })
    } else {
        OperationV1::Recall(RecallArgs {
            query,
            path,
            include_calls,
            limit,
            cursor,
            graph,
            body,
            story,
        })
    })
}

fn map_outline_cmd(
    path_pos: Option<String>,
    path_flag: Option<String>,
    include_calls: bool,
    limit: Option<usize>,
    cursor: Option<String>,
    story: Option<String>,
) -> Result<OperationV1, DomainError> {
    if let Some(path) = path_pos.or(path_flag) {
        return Ok(OperationV1::Outline(OutlineArgs {
            path,
            include_calls,
            limit,
            cursor,
        }));
    }
    if cursor.is_some() {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            "--cursor requires a file path",
        ));
    }
    Ok(OperationV1::Brief(BriefArgs {
        story,
        snapshot: None,
        as_of: None,
        markdown: false,
        task: None,
        body: false,
        commits: false,
    }))
}

fn map_source_and_write_cmd(command: Command) -> Result<OperationV1, DomainError> {
    match command {
        Command::Outline {
            path_pos,
            path_flag,
            include_calls,
            limit,
            cursor,
            story,
        } => map_outline_cmd(path_pos, path_flag, include_calls, limit, cursor, story),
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
            ttl,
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
            ttl_seconds: ttl,
        })),
        Command::Heartbeat {
            story,
            claim_id,
            run,
            beat_seq,
            model,
            ttl,
        } => Ok(OperationV1::Heartbeat(HeartbeatArgs {
            story,
            claim_id,
            run,
            beat_seq,
            model,
            ttl_seconds: ttl,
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
            id_pos,
            id_flag,
            snapshot,
            verify_evidence,
            view,
        } => {
            let resolved_view = match view {
                Some(CliInspectView::Story) => InspectView::Story,
                Some(CliInspectView::Default) => InspectView::Default,
                None if matches!(kind, Some(CliInspectKind::Story)) => InspectView::Story,
                None => InspectView::Default,
            };
            // A ticket-only view must not fail validation on a memory attempt (FR1 fix).
            let resolved_kind = match kind.unwrap_or(match resolved_view {
                InspectView::Story => CliInspectKind::Ticket,
                InspectView::Default => CliInspectKind::Memory,
            }) {
                CliInspectKind::Memory => InspectKind::Memory,
                CliInspectKind::Ticket | CliInspectKind::Story | CliInspectKind::Epic => {
                    InspectKind::Ticket
                }
            };
            Ok(OperationV1::Inspect(InspectArgs {
                snapshot,
                kind: resolved_kind,
                id: id_pos.or(id_flag).unwrap_or_default(),
                verify_evidence,
                view: resolved_view,
            }))
        }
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
                supersede_latest: args.supersede_latest,
                continues_session: args.continues_session,
                tier: None,
            })))
        }
        Command::HandoffResolve { id, request_id } => {
            Ok(OperationV1::HandoffResolve(HandoffResolveArgs {
                request_id: request_id.unwrap_or_else(new_uuid_v4),
                id,
            }))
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
