//! Command-line interface (`engram`): machine JSON `request`, named shorthands, `mcp`,
//! and operator commands (`ARCHITECTURE.md:25, 59, 73`).

use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::Arc;

use clap::{Parser, Subcommand, ValueEnum};

use crate::app::{AppDispatcher, Capabilities, SystemClock};
use crate::contract::{
    ActivityArgs, BootArgs, ClaimArgs, ClaimState, ClaimsArgs, CommitArgs, DecayArgs, DiffArgs,
    DomainError, ErrorCode, HeartbeatArgs, HistoryArgs, IndexArgs, InspectArgs, InspectKind,
    InspectView, LeaseMode, MemoryKind, MemorySearchArgs, MemorySetStatus, OperationV1,
    OutlineArgs, ReadyArgs, RecallArgs, ReleaseArgs, ReleaseClaimSpec, RequestBudget, RequestV1,
    RollbackArgs, WIRE_VERSION, decode_and_validate_request, validate_request,
};
use crate::transport::cli_ops::{
    cmd_backup, cmd_check, cmd_init, cmd_mcp, cmd_migrate, cmd_restore, cmd_revoke, cmd_status,
    emit_domain_error, read_bounded_stdin, read_commit_changes_stdin, resolve_bound_paths,
    write_stdout,
};

#[derive(Debug, Parser)]
#[command(
    name = "engram",
    version,
    about = "Local project memory and verified code outlines"
)]
struct Cli {
    /// Explicit bound worktree root directory (defaults to registered root containing cwd).
    #[arg(long, global = true)]
    root: Option<PathBuf>,

    /// Reference-token response budget (`cl100k_base`).
    #[arg(long, global = true)]
    budget: Option<usize>,

    /// UTF-8 byte response budget.
    #[arg(long, global = true)]
    budget_bytes: Option<usize>,

    /// Launch CLI in strict read-only mode (disables ledger writes and cache refresh).
    #[arg(long, global = true)]
    read_only: bool,

    #[command(subcommand)]
    command: Command,
}

#[derive(Debug, Clone, Copy, ValueEnum)]
enum CliMemoryKind {
    Invariant,
    Decision,
    Blocker,
    Finding,
    File,
}

impl From<CliMemoryKind> for MemoryKind {
    fn from(v: CliMemoryKind) -> Self {
        match v {
            CliMemoryKind::Invariant => Self::Invariant,
            CliMemoryKind::Decision => Self::Decision,
            CliMemoryKind::Blocker => Self::Blocker,
            CliMemoryKind::Finding => Self::Finding,
            CliMemoryKind::File => Self::File,
        }
    }
}

#[derive(Debug, Clone, Copy, ValueEnum)]
enum CliMemStatus {
    Active,
    Archived,
}

#[derive(Debug, Clone, Copy, ValueEnum)]
enum CliLeaseMode {
    Timer,
    Event,
}

#[derive(Debug, Clone, Copy, ValueEnum)]
enum CliClaimState {
    Active,
    Stale,
}

#[derive(Debug, Clone, Copy, ValueEnum)]
enum CliInspectKind {
    Memory,
    Ticket,
}

#[derive(Debug, Clone, Copy, ValueEnum)]
enum CliInspectView {
    Default,
    Story,
}

#[derive(Debug, Subcommand)]
enum Command {
    /// Consume one UTF-8 JSON RequestV1 on stdin and write one compact JSON envelope + LF.
    Request,
    /// Run stdio MCP (2025-06-18) server bound to one registered root.
    Mcp {
        /// Enable bounded derived L2 cache refresh and `engram_index`.
        #[arg(long)]
        allow_cache_refresh: bool,
        /// Enable authoritative ledger and lease write tools.
        #[arg(long)]
        allow_write: bool,
    },
    /// Deterministic bounded boot packet.
    Boot {
        #[arg(long)]
        snapshot: Option<String>,
        #[arg(long)]
        as_of: Option<String>,
        #[arg(long)]
        story: Option<String>,
        #[arg(long)]
        epic: Option<String>,
    },
    /// Search ledger memory text at a snapshot.
    #[command(name = "memory-search", alias = "memory_search")]
    MemorySearch {
        query: String,
        #[arg(long)]
        snapshot: Option<String>,
        #[arg(long)]
        kind: Option<CliMemoryKind>,
        #[arg(long)]
        story: Option<String>,
        #[arg(long)]
        path: Option<String>,
        #[arg(long, default_value = "active")]
        status: CliMemStatus,
        #[arg(long)]
        limit: Option<usize>,
        #[arg(long)]
        cursor: Option<String>,
    },
    /// Explain deterministic memory heat scores.
    Decay {
        #[arg(long)]
        snapshot: Option<String>,
        #[arg(long)]
        as_of: Option<String>,
        #[arg(long)]
        kind: Option<CliMemoryKind>,
        #[arg(long)]
        limit: Option<usize>,
        #[arg(long)]
        cursor: Option<String>,
    },
    /// List actionable unblocked todo stories.
    Ready {
        #[arg(long)]
        snapshot: Option<String>,
        #[arg(long)]
        epic: Option<String>,
        #[arg(long)]
        depth: Option<u8>,
        #[arg(long)]
        limit: Option<usize>,
        #[arg(long)]
        cursor: Option<String>,
    },
    /// Search verified working-tree code symbols.
    Recall {
        query: String,
        #[arg(long)]
        path: Option<String>,
        #[arg(long)]
        include_calls: bool,
        #[arg(long)]
        limit: Option<usize>,
        #[arg(long)]
        cursor: Option<String>,
    },
    /// Verified symbol outline for one source file.
    Outline {
        path: String,
        #[arg(long)]
        include_calls: bool,
        #[arg(long)]
        limit: Option<usize>,
        #[arg(long)]
        cursor: Option<String>,
    },
    /// Refresh derived L2 cache for one path or discovery page.
    Index {
        #[arg(long)]
        path: Option<String>,
        #[arg(long)]
        cursor: Option<String>,
    },
    /// Atomic ledger commit (reads structured `changes[]` JSON array from stdin).
    Commit {
        #[arg(short = 'm', long)]
        message: String,
        #[arg(long)]
        expect_head: String,
        #[arg(long)]
        request_id: String,
        #[arg(long)]
        actor: Option<String>,
        /// Commit zero changes as an explicit checkpoint without reading stdin.
        #[arg(long)]
        empty: bool,
        #[arg(long)]
        release_story: Option<String>,
        #[arg(long)]
        release_claim_id: Option<String>,
        #[arg(long)]
        release_run: Option<String>,
    },
    /// Append rollback snapshot restoring a prior snapshot state.
    Rollback {
        #[arg(long)]
        expect_head: String,
        #[arg(long)]
        request_id: String,
        #[arg(long)]
        target: String,
        #[arg(long)]
        actor: Option<String>,
    },
    /// List snapshot history newest-first.
    History {
        #[arg(long)]
        snapshot: Option<String>,
        #[arg(long)]
        limit: Option<usize>,
        #[arg(long)]
        cursor: Option<String>,
    },
    /// Structural diff between two snapshots.
    Diff {
        #[arg(long)]
        from: String,
        #[arg(long)]
        to: String,
        #[arg(long)]
        limit: Option<usize>,
        #[arg(long)]
        cursor: Option<String>,
    },
    /// Acquire an exclusive fenced claim on an eligible story.
    Claim {
        #[arg(long)]
        story: String,
        #[arg(long)]
        request_id: String,
        #[arg(long)]
        run: String,
        #[arg(long)]
        turn: String,
        #[arg(long)]
        session: String,
        #[arg(long)]
        harness: String,
        #[arg(long)]
        model: String,
        #[arg(long, default_value = "timer")]
        lease_mode: CliLeaseMode,
    },
    /// Renew an active fenced claim monotonically.
    Heartbeat {
        #[arg(long)]
        story: String,
        #[arg(long)]
        claim_id: String,
        #[arg(long)]
        run: String,
        #[arg(long)]
        beat_seq: u64,
        #[arg(long)]
        model: Option<String>,
    },
    /// Release an active fenced claim.
    Release {
        #[arg(long)]
        story: String,
        #[arg(long)]
        claim_id: String,
        #[arg(long)]
        run: String,
        #[arg(long)]
        request_id: String,
    },
    /// List current-epoch live/stale claims.
    Claims {
        #[arg(long)]
        story: Option<String>,
        #[arg(long)]
        state: Option<CliClaimState>,
        #[arg(long)]
        limit: Option<usize>,
        #[arg(long)]
        cursor: Option<String>,
    },
    /// Read ascending committed activity events.
    Activity {
        #[arg(long)]
        after_event_id: Option<String>,
        #[arg(long)]
        story: Option<String>,
        #[arg(long)]
        limit: Option<usize>,
    },
    /// Inspect a memory or ticket revision.
    Inspect {
        #[arg(long)]
        kind: CliInspectKind,
        #[arg(long)]
        id: String,
        #[arg(long)]
        snapshot: Option<String>,
        #[arg(long)]
        verify_evidence: bool,
        #[arg(long, default_value = "default")]
        view: CliInspectView,
    },
    // --- Operator-only CLI commands (never exposed as MCP tools) ---
    /// Initialize project ledger and register trusted worktree root.
    Init,
    /// Show ledger/cache sizes, HEAD, counts, and registered roots.
    Status,
    /// Deep integrity, foreign-key, FTS5, and full hash chain check.
    Check,
    /// Create verified ledger-only SQLite online backup.
    Backup {
        #[arg(long)]
        out: PathBuf,
    },
    /// Validate and restore backup into a brand-new private directory with fresh epoch.
    Restore {
        #[arg(long)]
        from: PathBuf,
        #[arg(long)]
        dest_dir: PathBuf,
    },
    /// Exclusively lock, back up, and migrate ledger schema.
    Migrate {
        #[arg(long)]
        backup_dir: PathBuf,
    },
    /// Operator force-revoke matching an exact current fence.
    Revoke {
        #[arg(long)]
        story: String,
        #[arg(long)]
        expect_claim: String,
        #[arg(long)]
        confirm: bool,
    },
}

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
                "invalid CLI arguments",
            ));
        }
    };

    match cli.command {
        Command::Init => cmd_init(cli.root),
        Command::Status => cmd_status(cli.root.as_deref()),
        Command::Check => cmd_check(cli.root.as_deref()),
        Command::Backup { out } => cmd_backup(cli.root.as_deref(), &out),
        Command::Restore { from, dest_dir } => cmd_restore(&from, &dest_dir),
        Command::Migrate { backup_dir } => cmd_migrate(cli.root.as_deref(), &backup_dir),
        Command::Revoke {
            story,
            expect_claim,
            confirm,
        } => cmd_revoke(cli.root.as_deref(), &story, &expect_claim, confirm),
        Command::Mcp {
            allow_cache_refresh,
            allow_write,
        } => cmd_mcp(cli.root.as_deref(), allow_cache_refresh, allow_write),
        other => run_v1_request_command(
            cli.root.as_deref(),
            cli.budget,
            cli.budget_bytes,
            cli.read_only,
            other,
        ),
    }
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
    let caps = if read_only {
        Capabilities::read_only()
    } else {
        Capabilities::full()
    };
    let mut dispatcher = match AppDispatcher::open(paths, caps, Arc::new(SystemClock)) {
        Ok(d) => d,
        Err(err) => return emit_domain_error(&err),
    };
    let res = dispatcher.dispatch(req);
    write_stdout(&res.json_with_lf);
    ExitCode::from(res.exit_code)
}

fn build_request_v1(
    command: Command,
    budget_tokens: Option<usize>,
    budget_bytes: Option<usize>,
) -> Result<RequestV1, DomainError> {
    if matches!(command, Command::Request) {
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
            query,
            snapshot,
            kind,
            story,
            path,
            status,
            limit,
            cursor,
        } => Ok(OperationV1::MemorySearch(MemorySearchArgs {
            query,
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
            query,
            path,
            include_calls,
            limit,
            cursor,
        } => Ok(OperationV1::Recall(RecallArgs {
            query,
            path,
            include_calls,
            limit,
            cursor,
        })),
        Command::Outline {
            path,
            include_calls,
            limit,
            cursor,
        } => Ok(OperationV1::Outline(OutlineArgs {
            path,
            include_calls,
            limit,
            cursor,
        })),
        Command::Index { path, cursor } => Ok(OperationV1::Index(IndexArgs { path, cursor })),
        Command::Commit {
            message,
            expect_head,
            request_id,
            actor,
            empty,
            release_story,
            release_claim_id,
            release_run,
        } => build_commit_op(
            message,
            expect_head,
            request_id,
            actor,
            empty,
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
            request_id,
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
            request_id,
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
                CliInspectKind::Ticket => InspectKind::Ticket,
            },
            id,
            verify_evidence,
            view: match view {
                CliInspectView::Default => InspectView::Default,
                CliInspectView::Story => InspectView::Story,
            },
        })),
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
    empty: bool,
    release: (Option<String>, Option<String>, Option<String>),
) -> Result<OperationV1, DomainError> {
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
    }))
}
