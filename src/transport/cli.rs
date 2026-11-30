//! Command-line interface (`engram`): machine JSON `request`, named shorthands, `mcp`,
//! and operator commands (`ARCHITECTURE.md:25, 59, 73`).

use std::process::ExitCode;

use clap::Parser;

use crate::contract::{
    DomainError, ErrorCode, RequestBudget, RequestV1, WIRE_VERSION, decode_and_validate_request,
    validate_request,
};
use crate::transport::cli_args::{Cli, Command};
use crate::transport::cli_map::command_to_operation;
use crate::transport::cli_ops::{
    cmd_backup, cmd_check, cmd_init, cmd_mcp, cmd_migrate, cmd_restore, cmd_revoke, cmd_status,
    emit_domain_error, open_dispatcher, read_bounded_stdin, resolve_bound_paths, write_stdout,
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
