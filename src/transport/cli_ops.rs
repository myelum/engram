//! Operator CLI commands (`init`, `status`, `check`, `backup`, `restore`, `migrate`, `revoke`)
//! and bounded stdin/stdout helpers (never exposed over MCP, `ARCHITECTURE.md:59`).

use std::fs;
use std::io::{self, IsTerminal, Read, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::Arc;

use serde_json::json;
use uuid::Uuid;

use crate::app::{AppDispatcher, Capabilities, Clock, SystemClock};
use crate::contract::{
    ChangeOp, CheckOutcome, DomainError, EnvelopeOk, ErrorCode, HandoffCheck, HandoffSaveArgs,
    MAX_INPUT_BYTES, OperationV1, WIRE_VERSION, canonical_to_serde_value, encode_envelope_with_lf,
    format_error_envelope, limits, parse_positive_decimal_id, parse_strict_json,
};
use crate::source::git::{compute_worktree_baseline, inspect_git_worktree};
use crate::store::ledger::LedgerStore;
use crate::store::migrations::{run_operator_migrate, run_operator_restore};
use crate::store::{
    ProjectPaths, build_project_paths, compute_project_key, compute_root_id, is_data_dir_read_only,
    resolve_data_dir, resolve_registered_root,
};
use crate::transport::cmdlog;
use crate::transport::mcp::{McpBinding, run_stdio_loop};

/// Writes exact bytes to stdout and flushes, propagating I/O failures.
pub fn write_stdout(text: &str) -> Result<(), io::Error> {
    let mut out = io::stdout().lock();
    out.write_all(text.as_bytes())?;
    out.flush()?;
    cmdlog::note_output(text);
    Ok(())
}

/// Writes a compact diagnostic code line to stderr (never echoes request bodies or secrets).
pub fn write_stderr_code(code: &str, msg: &str) {
    let mut err = io::stderr().lock();
    let _ = writeln!(err, "engram[{code}]: {msg}");
}

/// Emits a domain error envelope on stdout and returns its stable exit code.
pub fn emit_domain_error(err: &DomainError) -> ExitCode {
    let envelope = format_error_envelope(err, None);
    if write_stdout(&envelope).is_err() {
        return ExitCode::from(ErrorCode::IoError.exit_code());
    }
    ExitCode::from(err.code.exit_code())
}

/// Emits an operator success envelope on stdout and returns exit 0.
pub fn emit_ok_json(data: serde_json::Value) -> ExitCode {
    let env = EnvelopeOk {
        v: WIRE_VERSION,
        ok: true,
        data,
        truncated: false,
    };
    match encode_envelope_with_lf(&env) {
        Ok((s, _)) => {
            if write_stdout(&s).is_err() {
                return ExitCode::from(ErrorCode::IoError.exit_code());
            }
            ExitCode::SUCCESS
        }
        Err(_) => emit_domain_error(&DomainError::new(
            ErrorCode::InternalError,
            "failed encoding operator response",
        )),
    }
}

/// Reads bounded stdin bytes up to `MAX_INPUT_BYTES + 1` (rejects oversize payloads cleanly).
pub fn read_bounded_stdin() -> Result<Vec<u8>, DomainError> {
    let mut buf = Vec::new();
    let stdin = io::stdin();
    let mut handle = stdin.lock().take((MAX_INPUT_BYTES + 1) as u64);
    handle
        .read_to_end(&mut buf)
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed reading stdin"))?;
    if buf.len() > MAX_INPUT_BYTES {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            "stdin input exceeds 2 MiB limit",
        ));
    }
    Ok(buf)
}

/// Generates a canonical lowercase hyphenated UUIDv4 for CLI write shorthands.
#[must_use]
pub fn new_uuid_v4() -> String {
    Uuid::new_v4().hyphenated().to_string()
}

/// Reads a bounded UTF-8 notes file up to `limits::HANDOFF_NOTES` bytes (size-checked before screening).
pub fn read_bounded_notes_file(path: &Path) -> Result<String, DomainError> {
    read_bounded_utf8_file(path, "--notes-file", "handoff.notes", limits::HANDOFF_NOTES)
}

/// Reads bounded UTF-8 notes from stdin up to `limits::HANDOFF_NOTES` bytes (size-checked before screening).
pub fn read_bounded_notes_stdin() -> Result<String, DomainError> {
    let stdin = io::stdin();
    read_bounded_utf8_reader(
        stdin.lock(),
        "--notes-stdin",
        "handoff.notes",
        limits::HANDOFF_NOTES,
    )
}

/// Reads a bounded UTF-8 memory text file up to `limits::MEMORY_TEXT` bytes (size-checked before screening).
pub fn read_bounded_memory_text_file(path: &Path) -> Result<String, DomainError> {
    read_bounded_utf8_file(path, "--text-file", "memory.text", limits::MEMORY_TEXT)
}

fn read_bounded_utf8_file(
    path: &Path,
    flag_name: &str,
    field_name: &str,
    max_bytes: usize,
) -> Result<String, DomainError> {
    let file = fs::File::open(path).map_err(|_| {
        DomainError::new(ErrorCode::NotFound, format!("failed opening {flag_name}"))
    })?;
    read_bounded_utf8_reader(file, flag_name, field_name, max_bytes)
}

fn read_bounded_utf8_reader<R: Read>(
    reader: R,
    source_name: &str,
    field_name: &str,
    max_bytes: usize,
) -> Result<String, DomainError> {
    let mut buf = Vec::new();
    let mut handle = reader.take((max_bytes + 1) as u64);
    handle.read_to_end(&mut buf).map_err(|_| {
        DomainError::new(ErrorCode::IoError, format!("failed reading {source_name}"))
    })?;
    if buf.len() > max_bytes {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            format!("{field_name} must be <= {max_bytes} UTF-8 bytes"),
        ));
    }
    String::from_utf8(buf).map_err(|_| {
        DomainError::new(
            ErrorCode::InvalidInput,
            format!("{source_name} must be valid UTF-8"),
        )
    })
}

/// Reads optional `changes[]` JSON array from stdin for `engram commit` (empty if TTY or blank).
pub fn read_commit_changes_stdin(empty_flag: bool) -> Result<Vec<ChangeOp>, DomainError> {
    if empty_flag || io::stdin().is_terminal() {
        return Ok(Vec::new());
    }
    let bytes = read_bounded_stdin()?;
    let trimmed = bytes
        .iter()
        .copied()
        .skip_while(u8::is_ascii_whitespace)
        .count();
    if trimmed == 0 {
        return Ok(Vec::new());
    }
    let ast = parse_strict_json(&bytes).map_err(|_| {
        DomainError::new(
            ErrorCode::InvalidInput,
            "stdin changes must be valid strict JSON (no duplicate keys, depth <= 12)",
        )
    })?;
    let val = canonical_to_serde_value(&ast);
    serde_json::from_value::<Vec<ChangeOp>>(val).map_err(|_| {
        DomainError::new(
            ErrorCode::InvalidInput,
            "stdin changes must be a JSON array of valid change objects",
        )
    })
}

/// Reads a full `HandoffSaveArgs` JSON object from stdin for `engram handoff-save --stdin`.
pub fn read_handoff_save_stdin() -> Result<HandoffSaveArgs, DomainError> {
    let bytes = read_bounded_stdin()?;
    let ast = parse_strict_json(&bytes).map_err(|_| {
        DomainError::new(
            ErrorCode::InvalidInput,
            "stdin handoff must be valid strict JSON (no duplicate keys, depth <= 12)",
        )
    })?;
    let val = canonical_to_serde_value(&ast);
    serde_json::from_value::<HandoffSaveArgs>(val).map_err(|_| {
        DomainError::new(
            ErrorCode::InvalidInput,
            "stdin handoff must be a valid handoff_save JSON object",
        )
    })
}

/// Resolves bound registered `ProjectPaths` from explicit `--root` or current working directory.
pub fn resolve_bound_paths(explicit_root: Option<&Path>) -> Result<ProjectPaths, DomainError> {
    let data_dir = resolve_data_dir()?;
    let target = match explicit_root {
        Some(p) => p.to_path_buf(),
        None => std::env::current_dir()
            .map_err(|_| DomainError::new(ErrorCode::IoError, "cannot read current directory"))?,
    };
    resolve_registered_root(&data_dir, &target)
}

/// Opens the dispatcher. A read op on a read-only data directory falls back to read-only
/// capabilities, as if `--read-only` were passed; writes and cache refresh keep failing.
pub fn open_dispatcher(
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

/// Operator `engram init [--root DIR]`.
pub fn cmd_init(root_arg: Option<PathBuf>) -> ExitCode {
    match plain_init(root_arg, resolve_data_dir()) {
        Ok(val) => emit_ok_json(val),
        Err(err) => emit_domain_error(&err),
    }
}

/// Plain `init` keeps 1.5's error order: a data-directory error comes before a missing root.
fn plain_init(
    root_arg: Option<PathBuf>,
    data_dir: Result<PathBuf, DomainError>,
) -> Result<serde_json::Value, DomainError> {
    let data_dir = data_dir?;
    init_root(data_dir, init_target(root_arg)?)
}

/// Canonical directory named by `init --root` (default: the current directory).
pub(super) fn init_target(root_arg: Option<PathBuf>) -> Result<PathBuf, DomainError> {
    let target = match root_arg {
        Some(p) => p,
        None => std::env::current_dir()
            .map_err(|_| DomainError::new(ErrorCode::IoError, "cannot read current directory"))?,
    };
    let canonical_root = fs::canonicalize(&target)
        .map_err(|_| DomainError::new(ErrorCode::NotFound, "init root directory does not exist"))?;
    if !canonical_root.is_dir() {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            "init --root must be a directory",
        ));
    }
    Ok(canonical_root)
}

/// Creates the project ledger if absent, registers `canonical_root`, and returns `init`'s data.
pub(super) fn init_root(
    data_dir: PathBuf,
    canonical_root: PathBuf,
) -> Result<serde_json::Value, DomainError> {
    let git_info = inspect_git_worktree(&canonical_root);
    let project_key = compute_project_key(git_info.common_dir.as_deref(), &canonical_root);
    let root_id = compute_root_id(&canonical_root);
    let paths = build_project_paths(data_dir, project_key, root_id.clone(), canonical_root);
    let now = SystemClock.now_utc_secs();
    let (project_id, head, created) = LedgerStore::init_or_register_root(&paths, now)?;
    Ok(json!({
        "projectId": project_id,
        "rootId": root_id,
        "head": head,
        "created": created
    }))
}

/// Operator `engram status [--root DIR]`.
pub fn cmd_status(root_arg: Option<&Path>, read_only: bool) -> ExitCode {
    let res = (|| -> Result<serde_json::Value, DomainError> {
        let paths = resolve_bound_paths(root_arg)?;
        let git = inspect_git_worktree(&paths.root_path);
        let live_baseline = compute_worktree_baseline(&paths.root_path, &git);
        // A read-only data directory implies --read-only for this read command.
        let store = match LedgerStore::open_with_mode(paths.clone(), read_only) {
            Err(err) if !read_only && is_data_dir_read_only(&err) => {
                LedgerStore::open_with_mode(paths, true)?
            }
            other => other?,
        };
        let st = store.status_with_baseline(SystemClock.now_utc_secs(), Some(&live_baseline))?;
        serde_json::to_value(st)
            .map_err(|_| DomainError::new(ErrorCode::InternalError, "status serialize failed"))
    })();
    match res {
        Ok(val) => emit_ok_json(val),
        Err(err) => emit_domain_error(&err),
    }
}

/// Operator `engram check [--root DIR]` (under `--read-only`, runs every read-only check and
/// skips SQLite's writable FTS5 `integrity-check` command).
pub fn cmd_check(root_arg: Option<&Path>, read_only: bool) -> ExitCode {
    let res = (|| -> Result<serde_json::Value, DomainError> {
        let paths = resolve_bound_paths(root_arg)?;
        if read_only {
            let store = LedgerStore::open_with_mode(paths, true)?;
            let verified_snapshots = store.deep_check_read_only()?;
            return Ok(json!({
                "integrity": "ok",
                "verifiedSnapshots": verified_snapshots,
                "ftsCheckSkipped": true,
                "note": "FTS5 integrity-check skipped under --read-only"
            }));
        }
        let store = LedgerStore::open(paths)?;
        let verified_snapshots = store.deep_check()?;
        Ok(json!({
            "integrity": "ok",
            "verifiedSnapshots": verified_snapshots
        }))
    })();
    match res {
        Ok(val) => emit_ok_json(val),
        Err(err) => emit_domain_error(&err),
    }
}

/// Operator `engram backup --out FILE [--root DIR]`.
pub fn cmd_backup(root_arg: Option<&Path>, out_file: &Path, read_only: bool) -> ExitCode {
    let res = (|| -> Result<serde_json::Value, DomainError> {
        let paths = resolve_bound_paths(root_arg)?;
        let store = LedgerStore::open_with_mode(paths, read_only)?;
        store.backup(out_file)?;
        Ok(json!({
            "backupPath": out_file.to_string_lossy(),
            "ledgerOnly": true
        }))
    })();
    match res {
        Ok(val) => emit_ok_json(val),
        Err(err) => emit_domain_error(&err),
    }
}

/// Operator `engram restore --from BACKUP --dest-dir NEW_DIR`.
pub fn cmd_restore(from_backup: &Path, dest_dir: &Path) -> ExitCode {
    match run_operator_restore(from_backup, dest_dir, SystemClock.now_utc_secs()) {
        Ok(new_epoch) => emit_ok_json(json!({
            "destDir": dest_dir.to_string_lossy(),
            "newEpoch": new_epoch.to_string()
        })),
        Err(err) => emit_domain_error(&err),
    }
}

/// Operator `engram migrate --backup-dir DIR [--root DIR]`.
pub fn cmd_migrate(root_arg: Option<&Path>, backup_dir: &Path) -> ExitCode {
    let res = (|| -> Result<serde_json::Value, DomainError> {
        let paths = resolve_bound_paths(root_arg)?;
        let (applied, backup_path) = run_operator_migrate(
            &paths.ledger_db,
            &paths.maintenance_lock,
            backup_dir,
            SystemClock.now_utc_secs(),
        )?;
        Ok(json!({
            "appliedMigrations": applied,
            "backupPath": backup_path
        }))
    })();
    match res {
        Ok(val) => emit_ok_json(val),
        Err(err) => emit_domain_error(&err),
    }
}

/// Operator `engram revoke --story ID --expect-claim FENCE --confirm [--root DIR]`.
pub fn cmd_revoke(
    root_arg: Option<&Path>,
    story: &str,
    expect_claim: &str,
    confirm: bool,
) -> ExitCode {
    if !confirm {
        return emit_domain_error(&DomainError::new(
            ErrorCode::InvalidInput,
            "revoke requires explicit --confirm flag",
        ));
    }
    let res = (|| -> Result<serde_json::Value, DomainError> {
        let claim_id = parse_positive_decimal_id(expect_claim, "expect-claim")?;
        let paths = resolve_bound_paths(root_arg)?;
        let mut store = LedgerStore::open(paths)?;
        let event_id = store.operator_revoke(story, claim_id, &|| SystemClock.now_utc_secs())?;
        Ok(json!({
            "eventId": event_id.to_string(),
            "story": story,
            "revokedClaimId": claim_id.to_string()
        }))
    })();
    match res {
        Ok(val) => emit_ok_json(val),
        Err(err) => emit_domain_error(&err),
    }
}

/// Launches the stdio MCP `2025-06-18` server bound to one registered root for its lifetime.
/// An unregistered root starts it unbound (no tools); every other startup fault exits non-zero.
pub fn cmd_mcp(root_arg: Option<&Path>, allow_cache_refresh: bool, allow_write: bool) -> ExitCode {
    let caps = Capabilities {
        allow_cache_refresh,
        allow_write,
        operator: false,
    };
    let opened = resolve_bound_paths(root_arg)
        .and_then(|paths| AppDispatcher::open(paths, caps, Arc::new(SystemClock)));
    let mut binding = match opened {
        Ok(dispatcher) => McpBinding::Bound(Box::new(dispatcher)),
        Err(err) if err.code == ErrorCode::UnregisteredRoot => {
            write_stderr_code("unbound", &err.message);
            let cwd = root_arg
                .map(Path::to_path_buf)
                .or_else(|| std::env::current_dir().ok())
                .unwrap_or_else(|| PathBuf::from("."));
            McpBinding::Unbound { cwd }
        }
        Err(err) => {
            write_stderr_code("startup", &err.message);
            return ExitCode::from(err.code.exit_code());
        }
    };
    let stdin = io::stdin();
    let stdout = io::stdout();
    if let Err(err) = run_stdio_loop(&mut binding, stdin.lock(), stdout.lock()) {
        write_stderr_code("mcp_io", &err.to_string());
        return ExitCode::from(ErrorCode::IoError.exit_code());
    }
    ExitCode::SUCCESS
}

/// Parses `--check name|outcome[|platform[|file1,file2[|coverage]]]` flags and optional `--checks-json`.
pub fn parse_cli_handoff_checks(
    raw_flags: &[String],
    raw_json: Option<&str>,
) -> Result<Vec<HandoffCheck>, DomainError> {
    let mut out = Vec::new();
    if let Some(json_str) = raw_json {
        let canonical = parse_strict_json(json_str.as_bytes()).map_err(|_| {
            DomainError::new(
                ErrorCode::InvalidInput,
                "invalid JSON passed to --checks-json",
            )
        })?;
        let val = canonical_to_serde_value(&canonical);
        let parsed: Vec<HandoffCheck> = serde_json::from_value(val).map_err(|_| {
            DomainError::new(
                ErrorCode::InvalidInput,
                "--checks-json must be an array of HandoffCheck objects",
            )
        })?;
        out.extend(parsed);
    }
    for spec in raw_flags {
        out.push(parse_one_check_spec(spec)?);
    }
    Ok(out)
}

fn parse_one_check_spec(spec: &str) -> Result<HandoffCheck, DomainError> {
    let parts: Vec<&str> = spec.splitn(5, '|').collect();
    if parts.len() < 2 || parts[0].trim().is_empty() {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            "--check requires `name|pass|fail|untested[|platform[|file1,file2[|coverage]]]`",
        ));
    }
    let outcome = match parts[1].trim() {
        "pass" => CheckOutcome::Pass,
        "fail" => CheckOutcome::Fail,
        "untested" => CheckOutcome::Untested,
        _ => {
            return Err(DomainError::new(
                ErrorCode::InvalidInput,
                "--check outcome must be one of pass, fail, or untested",
            ));
        }
    };
    let opt = |idx: usize| -> Option<String> {
        parts
            .get(idx)
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
    };
    let files = parts
        .get(3)
        .map(|s| {
            s.split(',')
                .map(str::trim)
                .filter(|p| !p.is_empty())
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    Ok(HandoffCheck {
        name: parts[0].trim().to_owned(),
        platform: opt(2),
        command: None,
        outcome,
        coverage: opt(4),
        files,
        reported_by: None,
    })
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "unit test assertion on an error value")]
mod tests {
    use super::*;

    #[test]
    fn plain_init_reports_a_data_dir_error_before_a_missing_root() {
        let no_data_dir = DomainError::new(ErrorCode::IoError, "no data directory");
        let missing = Some(PathBuf::from("/nonexistent/engram-root"));
        let err = plain_init(missing, Err(no_data_dir)).unwrap_err();
        assert_eq!(err.code, ErrorCode::IoError, "{}", err.message);
    }
}
