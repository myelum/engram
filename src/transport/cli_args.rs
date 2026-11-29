//! Clap argument and subcommand definitions for the `engram` CLI.

use std::path::PathBuf;

use clap::{Args, Parser, Subcommand, ValueEnum};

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

    /// Reference-token response budget (`cl100k_base`; alias `--max-tokens`).
    #[arg(long, alias = "max-tokens", global = true)]
    pub(super) budget: Option<usize>,

    /// UTF-8 byte response budget (alias `--max-bytes`).
    #[arg(long, alias = "max-bytes", global = true)]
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
    /// Friendly CLI alias for `ticket`.
    Story,
    /// Friendly CLI alias for `ticket`.
    Epic,
}

#[derive(Debug, Clone, Copy, ValueEnum)]
pub(super) enum CliInspectView {
    Default,
    Story,
}

#[derive(Debug, Args)]
pub(super) struct CliRememberArgs {
    /// Memory category (`finding`, `decision`, `invariant`, `blocker`, or `file`).
    #[arg(long)]
    pub(super) kind: CliMemoryKind,
    /// Short summary title (<= 160 bytes).
    #[arg(long)]
    pub(super) title: String,
    /// Memory body text (<= 4096 bytes combined; mutually exclusive with --text-file).
    #[arg(
        long,
        required_unless_present = "text_file",
        conflicts_with = "text_file"
    )]
    pub(super) text: Option<String>,
    /// Read memory body text from a UTF-8 file (<= 4096 bytes before secret screening).
    #[arg(
        long = "text-file",
        required_unless_present = "text",
        conflicts_with = "text"
    )]
    pub(super) text_file: Option<PathBuf>,
    /// Optional explicit logical memory ID (defaults to `<KIND_PREFIX>-<8-hex>`).
    #[arg(long)]
    pub(super) id: Option<String>,
    /// Optional story ID linked to this memory (included in `engram resume --story`).
    #[arg(long)]
    pub(super) story: Option<String>,
    /// Pin this memory into the mandatory boot prefix tier (or matching stories when `--scope` is set).
    #[arg(long)]
    pub(super) pin: bool,
    /// Optional repo-relative path prefix scoping this invariant to matching stories (repeatable, max 16).
    #[arg(long = "scope")]
    pub(super) scope: Vec<String>,
    /// Optional comma-separated tags (e.g. `--tags sqlite,perf`).
    #[arg(long, value_delimiter = ',')]
    pub(super) tags: Vec<String>,
    /// Live-verified source evidence pointer (`PATH:START-END`, repeatable).
    #[arg(long = "evidence")]
    pub(super) evidence: Vec<String>,
    /// Expected current HEAD snapshot SHA-256 hash (defaults to live HEAD).
    #[arg(long)]
    pub(super) expect_head: Option<String>,
    /// Optional idempotency UUIDv4 (auto-generated when omitted).
    #[arg(long)]
    pub(super) request_id: Option<String>,
    /// Optional commit summary message (defaults to `remember <ID>: <TITLE>`).
    #[arg(short = 'm', long)]
    pub(super) message: Option<String>,
}

#[derive(Debug, Args)]
pub(super) struct CliHandoffSaveArgs {
    /// Read full handoff JSON object from stdin instead of flags.
    #[arg(long)]
    pub(super) stdin: bool,
    /// Optional idempotency UUIDv4 for this handoff (auto-generated when omitted).
    #[arg(long)]
    pub(super) request_id: Option<String>,
    /// Current-state summary (<= 4096 bytes).
    #[arg(long, required_unless_present = "stdin")]
    pub(super) summary: Option<String>,
    /// Optional story or epic ID linked to this handoff.
    #[arg(long)]
    pub(super) story: Option<String>,
    /// Optional Git branch name.
    #[arg(long)]
    pub(super) branch: Option<String>,
    /// Optional harness session identifier.
    #[arg(long)]
    pub(super) session: Option<String>,
    /// Optional harness name.
    #[arg(long)]
    pub(super) harness: Option<String>,
    /// Optional model name.
    #[arg(long)]
    pub(super) model: Option<String>,
    /// Optional approximate context token count at handoff time (e.g. 250000).
    #[arg(long)]
    pub(super) token_count: Option<u64>,
    /// Completed milestone bullet (repeatable, max 24, <= 512 bytes each).
    #[arg(long = "completed")]
    pub(super) completed: Vec<String>,
    /// Concrete next step (repeatable, max 24, <= 512 bytes each).
    #[arg(long = "next-step")]
    pub(super) next_step: Vec<String>,
    /// Root-relative touched file path (repeatable, max 64, <= 1024 bytes each).
    #[arg(long = "file")]
    pub(super) file: Vec<String>,
    /// Open question or decision needed (repeatable, max 12, <= 512 bytes each).
    #[arg(long = "open-question")]
    pub(super) open_question: Vec<String>,
    /// Verification / test gate output (multiline allowed, <= 2048 bytes).
    #[arg(long)]
    pub(super) verification: Option<String>,
    /// Optional multiline Markdown debug/evidence notes (<= 16384 bytes).
    #[arg(long, conflicts_with_all = ["notes_file", "notes_stdin"])]
    pub(super) notes: Option<String>,
    /// Read optional multiline Markdown notes from a UTF-8 file (<= 16384 bytes).
    #[arg(long = "notes-file", conflicts_with_all = ["notes", "notes_stdin"])]
    pub(super) notes_file: Option<PathBuf>,
    /// Read optional multiline Markdown notes from stdin (<= 16384 bytes).
    #[arg(long = "notes-stdin", conflicts_with_all = ["notes", "notes_file", "stdin"])]
    pub(super) notes_stdin: bool,
    /// Structured verification check: `name|pass|platform|file1,file2|coverage` (repeatable).
    #[arg(long = "check")]
    pub(super) check: Vec<String>,
    /// Structured verification checks as a JSON array of HandoffCheck objects.
    #[arg(long = "checks-json")]
    pub(super) checks_json: Option<String>,
    /// Prior handoff ID superseded by this checkpoint.
    #[arg(long)]
    pub(super) supersedes_id: Option<String>,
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
    /// Story-scoped resume packet with handoff baseline, dependency diffs, and live check drift.
    Resume {
        /// Target story ID to resume.
        #[arg(long)]
        story: String,
        /// Optional snapshot SHA-256 hash (defaults to HEAD).
        #[arg(long)]
        snapshot: Option<String>,
        /// Optional explicit UTC timestamp (`YYYY-MM-DDTHH:MM:SSZ`).
        #[arg(long)]
        as_of: Option<String>,
    },
    /// Generate a delegated subagent work brief from a story's live resume state and scoped rules.
    Brief {
        /// Target story ID to delegate.
        #[arg(long)]
        story: String,
        /// Optional snapshot SHA-256 hash (defaults to HEAD).
        #[arg(long)]
        snapshot: Option<String>,
        /// Optional explicit UTC timestamp (`YYYY-MM-DDTHH:MM:SSZ`).
        #[arg(long)]
        as_of: Option<String>,
        /// Include a compact ready-to-dispatch Markdown brief in `data.markdown`.
        #[arg(long)]
        markdown: bool,
    },
    /// Search ledger memory text at a snapshot.
    #[command(name = "memory-search", alias = "memory_search")]
    MemorySearch {
        /// Search terms (or pass --query).
        #[arg(
            value_name = "QUERY",
            required_unless_present = "query_flag",
            conflicts_with = "query_flag"
        )]
        query_pos: Option<String>,
        /// Search terms (alternative to positional QUERY).
        #[arg(long = "query", value_name = "QUERY", conflicts_with = "query_pos")]
        query_flag: Option<String>,
        /// Snapshot SHA-256 hash (defaults to HEAD).
        #[arg(long)]
        snapshot: Option<String>,
        /// Filter by memory kind.
        #[arg(long)]
        kind: Option<CliMemoryKind>,
        /// Filter by linked story ID.
        #[arg(long)]
        story: Option<String>,
        /// Filter by evidence relative path.
        #[arg(long)]
        path: Option<String>,
        /// Memory set status (`active` or `archived`).
        #[arg(long, default_value = "active")]
        status: CliMemStatus,
        /// Maximum items per page (1..=100).
        #[arg(long)]
        limit: Option<usize>,
        /// Opaque continuation cursor from a prior page.
        #[arg(long)]
        cursor: Option<String>,
    },
    /// Explain deterministic memory heat scores.
    Decay {
        /// Snapshot SHA-256 hash (defaults to HEAD).
        #[arg(long)]
        snapshot: Option<String>,
        /// Explicit UTC timestamp (`YYYY-MM-DDTHH:MM:SSZ`).
        #[arg(long)]
        as_of: Option<String>,
        /// Filter by memory kind.
        #[arg(long)]
        kind: Option<CliMemoryKind>,
        /// Maximum items per page (1..=100).
        #[arg(long)]
        limit: Option<usize>,
        /// Opaque continuation cursor from a prior page.
        #[arg(long)]
        cursor: Option<String>,
    },
    /// List actionable unblocked todo stories.
    Ready {
        /// Snapshot SHA-256 hash (defaults to HEAD).
        #[arg(long)]
        snapshot: Option<String>,
        /// Filter to stories under one epic ID.
        #[arg(long)]
        epic: Option<String>,
        /// Dependency graph depth (0..=2).
        #[arg(long)]
        depth: Option<u8>,
        /// Maximum items per page (1..=100).
        #[arg(long)]
        limit: Option<usize>,
        /// Opaque continuation cursor from a prior page.
        #[arg(long)]
        cursor: Option<String>,
    },
    /// Search verified working-tree code symbols.
    Recall {
        /// Symbol name or query terms (or pass --query).
        #[arg(
            value_name = "QUERY",
            required_unless_present = "query_flag",
            conflicts_with = "query_flag"
        )]
        query_pos: Option<String>,
        /// Symbol name or query terms (alternative to positional QUERY).
        #[arg(long = "query", value_name = "QUERY", conflicts_with = "query_pos")]
        query_flag: Option<String>,
        /// Restrict recall to one root-relative file path.
        #[arg(long)]
        path: Option<String>,
        /// Include syntactic call sites alongside declarations.
        #[arg(long)]
        include_calls: bool,
        /// Maximum symbol hits per page (1..=100).
        #[arg(long)]
        limit: Option<usize>,
        /// Opaque continuation cursor from a prior page.
        #[arg(long)]
        cursor: Option<String>,
    },
    /// Verified symbol outline for one source file.
    Outline {
        /// Root-relative source path (or pass --path).
        #[arg(
            value_name = "PATH",
            required_unless_present = "path_flag",
            conflicts_with = "path_flag"
        )]
        path_pos: Option<String>,
        /// Root-relative source path (alternative to positional PATH).
        #[arg(long = "path", value_name = "PATH", conflicts_with = "path_pos")]
        path_flag: Option<String>,
        /// Include syntactic call sites alongside declarations.
        #[arg(long)]
        include_calls: bool,
        /// Maximum symbols per page (1..=100).
        #[arg(long)]
        limit: Option<usize>,
        /// Opaque continuation cursor from a prior page.
        #[arg(long)]
        cursor: Option<String>,
    },
    /// Refresh derived L2 cache for one path, one discovery page, or the full worktree (`--all`).
    Index {
        /// Optional root-relative source path to index directly.
        #[arg(value_name = "PATH", conflicts_with = "path_flag")]
        path_pos: Option<String>,
        /// Optional root-relative source path to index directly.
        #[arg(long = "path", value_name = "PATH", conflicts_with = "path_pos")]
        path_flag: Option<String>,
        /// Opaque continuation cursor for paged worktree indexing.
        #[arg(long)]
        cursor: Option<String>,
        /// Index all eligible files in the worktree in one full sweep.
        #[arg(long)]
        all: bool,
    },
    /// Ergonomic shorthand to persist one verified memory entry via an atomic commit.
    Remember(Box<CliRememberArgs>),
    /// Atomic ledger commit (reads structured `changes[]` JSON array from stdin).
    #[command(
        after_help = "Stdin JSON examples:\n  [{\"type\":\"memory.put\",\"id\":\"D1\",\"kind\":\"decision\",\"text\":\"...\",\"origin\":\"agent\"}]\n  [{\"type\":\"ticket.put\",\"id\":\"S1\",\"kind\":\"story\",\"epic\":\"E1\",\"title\":\"...\",\"status\":\"todo\",\"priority\":1}]\n  [{\"type\":\"ticket.patch\",\"id\":\"S1\",\"status\":\"done\",\"acceptance\":\"...\"}]\n  [{\"type\":\"edge.add\",\"story\":\"S2\",\"requires\":\"S1\"}]"
    )]
    Commit {
        /// Commit summary message.
        #[arg(short = 'm', long)]
        message: String,
        /// Expected current HEAD snapshot SHA-256 hash.
        #[arg(long)]
        expect_head: String,
        /// Optional idempotency UUIDv4 for this commit (auto-generated when omitted, unused with --dry-run).
        #[arg(long)]
        request_id: Option<String>,
        /// Optional actor label (defaults to `agent`).
        #[arg(long)]
        actor: Option<String>,
        /// Commit zero changes as an explicit checkpoint without reading stdin.
        #[arg(long)]
        empty: bool,
        /// Validate CAS, changes, pins, DAG, and leases inside a rolled-back transaction without mutating HEAD.
        #[arg(long)]
        dry_run: bool,
        /// Story ID of active lease to atomically release on commit.
        #[arg(long)]
        release_story: Option<String>,
        /// Fence claimId of active lease to release on commit.
        #[arg(long)]
        release_claim_id: Option<String>,
        /// Run UUID of active lease to release on commit.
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
        /// Optional idempotency UUIDv4 (auto-generated when omitted).
        #[arg(long)]
        request_id: Option<String>,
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
        /// Optional idempotency UUIDv4 (auto-generated when omitted).
        #[arg(long)]
        request_id: Option<String>,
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
    /// Read latest open or specific structured session handoffs.
    Handoff {
        /// Specific handoff ID to inspect across epochs.
        #[arg(long)]
        id: Option<String>,
        /// Filter to handoffs for one story or epic ID.
        #[arg(long)]
        story: Option<String>,
        /// Include already-resolved or superseded handoffs.
        #[arg(long)]
        include_resolved: bool,
        /// Maximum handoffs per page (1..=100, default 5).
        #[arg(long)]
        limit: Option<usize>,
        /// Opaque continuation cursor from a prior page.
        #[arg(long)]
        cursor: Option<String>,
    },
    /// Save a bounded structured session handoff for clean-session resume (flags or --stdin JSON).
    #[command(name = "handoff-save", alias = "handoff_save")]
    HandoffSave(Box<CliHandoffSaveArgs>),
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
