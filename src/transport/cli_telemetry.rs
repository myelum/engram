//! Operator/adapter CLI subcommands for ELR v2.0 WAL token-savings telemetry
//! (`engram telemetry record` / `engram telemetry summary`; never exposed over MCP).

use std::path::Path;
use std::process::ExitCode;

use clap::{Args, Subcommand, ValueEnum};

use crate::app::{Clock, SystemClock};
use crate::contract::{DomainError, ErrorCode};
use crate::core::telemetry::{
    MAX_TELEMETRY_RECENT, TelemetryEventInput, TelemetryEventView, TelemetryKind, summarize_events,
};
use crate::store::is_data_dir_read_only;
use crate::store::telemetry::{load_telemetry_rows, record_telemetry};
use crate::transport::cli_ops::{emit_domain_error, emit_ok_json, resolve_bound_paths};

/// CLI arguments for `engram telemetry`.
#[derive(Debug, Args)]
pub(super) struct TelemetryArgs {
    #[command(subcommand)]
    pub(super) command: TelemetryCommand,
}

/// Supported `kind` values for `engram telemetry`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, ValueEnum)]
pub(super) enum CliTelemetryKind {
    Rerank,
    #[value(name = "ci_slice", alias = "ci-slice")]
    CiSlice,
    Extract,
    Route,
}

impl From<CliTelemetryKind> for TelemetryKind {
    fn from(value: CliTelemetryKind) -> Self {
        match value {
            CliTelemetryKind::Rerank => Self::Rerank,
            CliTelemetryKind::CiSlice => Self::CiSlice,
            CliTelemetryKind::Extract => Self::Extract,
            CliTelemetryKind::Route => Self::Route,
        }
    }
}

/// Subcommands under `engram telemetry`.
#[derive(Debug, Subcommand)]
pub(super) enum TelemetryCommand {
    /// Record one ELR v2.0 token-savings event to the project's WAL telemetry DB.
    Record {
        /// Pipeline stage kind (`rerank`, `ci_slice`, `extract`, or `route`).
        #[arg(long, value_enum)]
        kind: CliTelemetryKind,
        /// Execution backend label (e.g. `openrouter`, `offline_rust`, `stage0`).
        #[arg(long)]
        backend: String,
        /// Optional model slug used for this event.
        #[arg(long)]
        model: Option<String>,
        /// Approximate raw input tokens before compression/pruning.
        #[arg(long)]
        raw_tokens: u64,
        /// Approximate emitted tokens after compression/pruning.
        #[arg(long)]
        emitted_tokens: u64,
        /// End-to-end stage latency in milliseconds.
        #[arg(long)]
        latency_ms: u64,
    },
    /// Summarize recorded ELR v2.0 token savings and latency from the project's WAL telemetry DB.
    Summary {
        /// Optional filter by pipeline stage kind.
        #[arg(long, value_enum)]
        kind: Option<CliTelemetryKind>,
        /// Optional rolling lookback window in hours (e.g. `24`).
        #[arg(long, value_name = "HOURS")]
        since_hours: Option<u64>,
        /// Include up to N newest individual events (0..=50, default 0).
        #[arg(long, default_value_t = 0)]
        recent: usize,
    },
}

/// Executes `engram telemetry record|summary`.
pub(super) fn cmd_telemetry(root: Option<&Path>, read_only: bool, args: TelemetryArgs) -> ExitCode {
    match args.command {
        TelemetryCommand::Record {
            kind,
            backend,
            model,
            raw_tokens,
            emitted_tokens,
            latency_ms,
        } => {
            if read_only {
                return emit_domain_error(&DomainError::new(
                    ErrorCode::PermissionDenied,
                    "telemetry record is disabled under --read-only",
                ));
            }
            let input = TelemetryEventInput {
                kind: kind.into(),
                backend,
                model: model.and_then(|m| {
                    let trimmed = m.trim();
                    (!trimmed.is_empty()).then(|| trimmed.to_owned())
                }),
                raw_tokens,
                emitted_tokens,
                latency_ms,
            };
            cmd_record(root, &input)
        }
        TelemetryCommand::Summary {
            kind,
            since_hours,
            recent,
        } => cmd_summary(root, read_only, kind.map(Into::into), since_hours, recent),
    }
}

fn cmd_record(root: Option<&Path>, input: &TelemetryEventInput) -> ExitCode {
    let res = (|| -> Result<serde_json::Value, DomainError> {
        let paths = resolve_bound_paths(root)?;
        let row = record_telemetry(&paths.project_dir, input, SystemClock.now_utc_secs())?;
        let view = TelemetryEventView::from(&row);
        serde_json::to_value(view)
            .map_err(|_| DomainError::new(ErrorCode::InternalError, "telemetry serialize failed"))
    })();
    match res {
        Ok(val) => emit_ok_json(val),
        Err(err) => emit_domain_error(&err),
    }
}

fn cmd_summary(
    root: Option<&Path>,
    read_only: bool,
    kind: Option<TelemetryKind>,
    since_hours: Option<u64>,
    recent: usize,
) -> ExitCode {
    if recent > MAX_TELEMETRY_RECENT {
        return emit_domain_error(&DomainError::new(
            ErrorCode::InvalidInput,
            format!("--recent must be <= {MAX_TELEMETRY_RECENT}"),
        ));
    }
    let res = (|| -> Result<serde_json::Value, DomainError> {
        let paths = resolve_bound_paths(root)?;
        let since_secs = since_hours.map(|hours| {
            let delta = i64::try_from(hours.saturating_mul(3600)).unwrap_or(i64::MAX);
            SystemClock.now_utc_secs().saturating_sub(delta)
        });
        let rows = match load_telemetry_rows(&paths.project_dir, kind, since_secs, read_only) {
            Err(err) if !read_only && is_data_dir_read_only(&err) => {
                load_telemetry_rows(&paths.project_dir, kind, since_secs, true)?
            }
            other => other?,
        };
        let summary = summarize_events(&rows, since_secs, recent);
        serde_json::to_value(summary)
            .map_err(|_| DomainError::new(ErrorCode::InternalError, "telemetry serialize failed"))
    })();
    match res {
        Ok(val) => emit_ok_json(val),
        Err(err) => emit_domain_error(&err),
    }
}
