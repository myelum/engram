//! Clap argument and subcommand definitions for the `engram` CLI.

use std::path::PathBuf;

use clap::{Parser, Subcommand, ValueEnum};

use crate::contract::MemoryKind;

#[derive(Debug, Parser)]
#[command(
    name = "engram",
    version,
    about = "Local project memory and verified code outlines"
)]
pub(super) struct Cli {
    /// Explicit bound worktree root directory (defaults to registered root containing cwd).
    #[arg(long, global = true)]
    pub(super) root: Option<PathBuf>,

    /// Reference-token response budget (`cl100k_base`).
    #[arg(long, global = true)]
    pub(super) budget: Option<usize>,

    /// UTF-8 byte response budget.
    #[arg(long, global = true)]
    pub(super) budget_bytes: Option<usize>,

    /// Launch CLI in strict read-only mode (disables ledger writes and cache refresh).
    #[arg(long, global = true)]
    pub(super) read_only: bool,

    #[command(subcommand)]
    pub(super) command: Command,
}

#[derive(Debug, Clone, Copy, ValueEnum)]
pub(super) enum CliMemoryKind {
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
pub(super) enum CliMemStatus {
    Active,
    Archived,
}

#[derive(Debug, Clone, Copy, ValueEnum)]
pub(super) enum CliLeaseMode {
    Timer,
    Event,
}

#[derive(Debug, Clone, Copy, ValueEnum)]
pub(super) enum CliClaimState {
    Active,
    Stale,
}

#[derive(Debug, Clone, Copy, ValueEnum)]
pub(super) enum CliInspectKind {
    Memory,
    Ticket,
}

#[derive(Debug, Clone, Copy, ValueEnum)]
pub(super) enum CliInspectView {
    Default,
    Story,
}

#[derive(Debug, Subcommand)]
pub(super) enum Command {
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
