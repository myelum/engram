//! Disposable per-project SQLite WAL telemetry ledger (`<project_dir>/telemetry.db`).
//!
//! Kept strictly separate from authoritative `engram.db` and worktree `cache.db` (never
//! `ATTACH`ed, zero contention with ledger writes/leases, no `engram.db` schema migration).
//! Every writable close restores `-wal`/`-shm` sidecars via [`SidecarKeeper`] (`INV-3e66e624`).

use std::fs::{self, File};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{Connection, OpenFlags, TransactionBehavior, params};

use crate::contract::{DomainError, ErrorCode};
use crate::core::telemetry::{
    TelemetryEventInput, TelemetryKind, TelemetryRow, validate_telemetry_input,
};
use crate::store::ledger::SidecarKeeper;
use crate::store::ledger_init::sidecar_path;
use crate::store::{
    map_sqlite_read_err, map_sqlite_stmt_err, open_lock_file, open_private_file_create,
    verify_db_and_sidecars, verify_private_path,
};

/// SQLite `PRAGMA application_id` identifying an Engram WAL telemetry database (`"ENTL"`).
pub const TELEMETRY_APPLICATION_ID: i32 = 0x454E_544C;
/// Current schema `PRAGMA user_version` for `telemetry.db`.
pub const TELEMETRY_SCHEMA_VERSION: i32 = 1;

const TELEMETRY_DB_NAME: &str = "telemetry.db";
const TELEMETRY_LOCK_NAME: &str = "telemetry.lock";

const TELEMETRY_SCHEMA_SQL: &str = r#"
CREATE TABLE elr_telemetry (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('rerank', 'ci_slice', 'extract', 'route')),
    backend TEXT NOT NULL,
    model TEXT,
    raw_tokens INTEGER NOT NULL CHECK (raw_tokens >= 0),
    emitted_tokens INTEGER NOT NULL CHECK (emitted_tokens >= 0),
    latency_ms INTEGER NOT NULL CHECK (latency_ms >= 0)
) STRICT;

CREATE INDEX idx_elr_telemetry_at ON elr_telemetry(at DESC, id DESC);
CREATE INDEX idx_elr_telemetry_kind_at ON elr_telemetry(kind, at DESC);
"#;

/// Path to one project's WAL telemetry database (`<project_dir>/telemetry.db`).
#[must_use]
pub fn telemetry_db_path(project_dir: &Path) -> PathBuf {
    project_dir.join(TELEMETRY_DB_NAME)
}

/// Records one validated ELR v2.0 telemetry event in `<project_dir>/telemetry.db` (WAL mode).
pub fn record_telemetry(
    project_dir: &Path,
    input: &TelemetryEventInput,
    now_secs: i64,
) -> Result<TelemetryRow, DomainError> {
    validate_telemetry_input(input)?;
    verify_private_path(project_dir, true)?;

    let db_path = telemetry_db_path(project_dir);
    let lock_path = project_dir.join(TELEMETRY_LOCK_NAME);
    ensure_telemetry_db_initialized(&db_path, &lock_path)?;

    let lock = acquire_shared_lock(&lock_path, false)?;
    verify_db_and_sidecars(&db_path)?;

    // Declared BEFORE `conn` and AFTER `lock`: `conn` closes first, then `SidecarKeeper`
    // restores `-wal`/`-shm` while the lock is still held (`INV-3e66e624`).
    let _sidecars = SidecarKeeper::new(&db_path);
    let mut conn = Connection::open_with_flags(
        &db_path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed opening telemetry.db"))?;
    conn.busy_timeout(Duration::from_millis(250))
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed setting telemetry timeout"))?;
    verify_telemetry_header(&conn)?;
    configure_writable_wal(&conn)?;

    let raw_i64 = i64::try_from(input.raw_tokens)
        .map_err(|_| DomainError::new(ErrorCode::InvalidInput, "raw_tokens out of range"))?;
    let emitted_i64 = i64::try_from(input.emitted_tokens)
        .map_err(|_| DomainError::new(ErrorCode::InvalidInput, "emitted_tokens out of range"))?;
    let latency_i64 = i64::try_from(input.latency_ms)
        .map_err(|_| DomainError::new(ErrorCode::InvalidInput, "latency_ms out of range"))?;

    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| map_sqlite_stmt_err(&e, "failed starting telemetry write transaction"))?;
    tx.execute(
        "INSERT INTO elr_telemetry (at, kind, backend, model, raw_tokens, emitted_tokens, latency_ms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            now_secs,
            input.kind.as_str(),
            input.backend,
            input.model,
            raw_i64,
            emitted_i64,
            latency_i64,
        ],
    )
    .map_err(|e| map_sqlite_stmt_err(&e, "failed inserting telemetry event"))?;
    let id = tx.last_insert_rowid();
    tx.commit()
        .map_err(|e| map_sqlite_stmt_err(&e, "failed committing telemetry event"))?;
    drop(conn);
    drop(_sidecars);
    drop(lock);

    Ok(TelemetryRow {
        id,
        at: now_secs,
        kind: input.kind,
        backend: input.backend.clone(),
        model: input.model.clone(),
        raw_tokens: input.raw_tokens,
        emitted_tokens: input.emitted_tokens,
        latency_ms: input.latency_ms,
    })
}

/// Loads persisted telemetry rows using a read-only SQLite connection.
///
/// If `telemetry.db` does not exist yet, returns an empty vector without creating any files.
pub fn load_telemetry_rows(
    project_dir: &Path,
    kind_filter: Option<TelemetryKind>,
    since_secs: Option<i64>,
    read_only: bool,
) -> Result<Vec<TelemetryRow>, DomainError> {
    verify_private_path(project_dir, true)?;
    let db_path = telemetry_db_path(project_dir);
    match fs::symlink_metadata(&db_path) {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => {
            return Err(DomainError::new(
                ErrorCode::IoError,
                "failed inspecting telemetry.db metadata",
            ));
        }
        Ok(_) => verify_db_and_sidecars(&db_path)?,
    }

    let lock_path = project_dir.join(TELEMETRY_LOCK_NAME);
    let _lock = acquire_shared_lock(&lock_path, read_only)?;

    let conn = open_readonly_with_sidecar_retry(&db_path)?;
    let kind_str = kind_filter.map(TelemetryKind::as_str);
    let mut stmt = conn
        .prepare(
            "SELECT id, at, kind, backend, model, raw_tokens, emitted_tokens, latency_ms
             FROM elr_telemetry
             WHERE (?1 IS NULL OR kind = ?1)
               AND (?2 IS NULL OR at >= ?2)
             ORDER BY at DESC, id DESC",
        )
        .map_err(|e| map_sqlite_read_err(&e, "failed preparing telemetry query"))?;

    let mut rows_out = Vec::new();
    let iter = stmt
        .query_map(params![kind_str, since_secs], decode_telemetry_row)
        .map_err(|e| map_sqlite_read_err(&e, "failed querying telemetry events"))?;
    for row in iter {
        let decoded =
            row.map_err(|e| map_sqlite_read_err(&e, "failed decoding telemetry row"))??;
        rows_out.push(decoded);
    }
    Ok(rows_out)
}

fn ensure_telemetry_db_initialized(db_path: &Path, lock_path: &Path) -> Result<(), DomainError> {
    match fs::symlink_metadata(db_path) {
        Ok(_) => return Ok(()),
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(_) => {
            return Err(DomainError::new(
                ErrorCode::IoError,
                "failed checking telemetry.db existence",
            ));
        }
    }

    let lock = open_lock_file(lock_path, false)?;
    lock.lock().map_err(|_| {
        DomainError::new(
            ErrorCode::Busy,
            "telemetry lock held exclusively; retry shortly",
        )
    })?;

    // Re-check under exclusive lock in case a concurrent process just initialized it.
    match fs::symlink_metadata(db_path) {
        Ok(_) => return Ok(()),
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(_) => {
            return Err(DomainError::new(
                ErrorCode::IoError,
                "failed re-checking telemetry.db under lock",
            ));
        }
    }

    let _pre = open_private_file_create(db_path, true)?;
    drop(_pre);

    // Declared BEFORE `conn` so writable close restores `-wal`/`-shm` (`INV-3e66e624`).
    let _sidecars = SidecarKeeper::new(db_path);
    let mut conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed creating telemetry.db"))?;
    conn.busy_timeout(Duration::from_millis(250))
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed setting telemetry timeout"))?;
    configure_writable_wal(&conn)?;

    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed starting telemetry init tx"))?;
    tx.execute_batch(TELEMETRY_SCHEMA_SQL)
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed creating telemetry schema"))?;
    tx.pragma_update(None, "application_id", TELEMETRY_APPLICATION_ID)
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed setting telemetry app_id"))?;
    tx.pragma_update(None, "user_version", TELEMETRY_SCHEMA_VERSION)
        .map_err(|_| {
            DomainError::new(ErrorCode::IoError, "failed setting telemetry user_version")
        })?;
    tx.commit()
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed committing telemetry init"))?;
    drop(conn);
    drop(_sidecars);
    drop(lock);
    Ok(())
}

fn acquire_shared_lock(lock_path: &Path, read_only: bool) -> Result<File, DomainError> {
    let file = open_lock_file(lock_path, read_only)?;
    file.lock_shared()
        .map_err(|_| DomainError::new(ErrorCode::Busy, "telemetry lock is busy; retry shortly"))?;
    Ok(file)
}

fn configure_writable_wal(conn: &Connection) -> Result<(), DomainError> {
    conn.execute_batch(
        "PRAGMA foreign_keys = ON;\
         PRAGMA journal_mode = WAL;\
         PRAGMA synchronous = FULL;\
         PRAGMA wal_autocheckpoint = 1000;",
    )
    .map_err(|_| {
        DomainError::new(
            ErrorCode::IoError,
            "failed configuring telemetry WAL PRAGMAs",
        )
    })
}

fn open_readonly_with_sidecar_retry(db_path: &Path) -> Result<Connection, DomainError> {
    let first = open_readonly_once(db_path);
    if let Err(err) = &first
        && err.code == ErrorCode::IoError
        && has_missing_sidecars(db_path)
    {
        std::thread::sleep(Duration::from_millis(10));
        return open_readonly_once(db_path);
    }
    first
}

fn open_readonly_once(db_path: &Path) -> Result<Connection, DomainError> {
    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed opening telemetry.db read-only"))?;
    conn.busy_timeout(Duration::from_millis(250))
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed setting telemetry timeout"))?;
    verify_telemetry_header(&conn)?;
    conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA query_only = ON;")
        .map_err(|_| {
            DomainError::new(
                ErrorCode::IoError,
                "failed configuring read-only telemetry PRAGMAs",
            )
        })?;
    Ok(conn)
}

fn verify_telemetry_header(conn: &Connection) -> Result<(), DomainError> {
    let app_id: i32 = conn
        .pragma_query_value(None, "application_id", |r| r.get(0))
        .map_err(|e| map_sqlite_read_err(&e, "failed reading telemetry application_id"))?;
    if app_id != TELEMETRY_APPLICATION_ID {
        return Err(DomainError::new(
            ErrorCode::Corrupt,
            "telemetry.db application_id mismatch",
        ));
    }
    let user_ver: i32 = conn
        .pragma_query_value(None, "user_version", |r| r.get(0))
        .map_err(|e| map_sqlite_read_err(&e, "failed reading telemetry user_version"))?;
    if user_ver > TELEMETRY_SCHEMA_VERSION {
        return Err(DomainError::new(
            ErrorCode::UnsupportedVersion,
            "telemetry.db schema version is newer than this engram binary",
        ));
    }
    if user_ver != TELEMETRY_SCHEMA_VERSION {
        return Err(DomainError::new(
            ErrorCode::Corrupt,
            "telemetry.db schema version is unsupported",
        ));
    }
    let qc: String = conn
        .query_row("PRAGMA quick_check", [], |r| r.get(0))
        .map_err(|e| map_sqlite_read_err(&e, "telemetry quick_check failed"))?;
    if qc != "ok" {
        return Err(DomainError::new(
            ErrorCode::Corrupt,
            "telemetry.db failed SQLite quick_check",
        ));
    }
    Ok(())
}

fn has_missing_sidecars(db_path: &Path) -> bool {
    ["-wal", "-shm"]
        .iter()
        .any(|suffix| !sidecar_path(db_path, suffix).exists())
}

fn decode_telemetry_row(
    r: &rusqlite::Row<'_>,
) -> rusqlite::Result<Result<TelemetryRow, DomainError>> {
    let id: i64 = r.get(0)?;
    let at: i64 = r.get(1)?;
    let kind_raw: String = r.get(2)?;
    let backend: String = r.get(3)?;
    let model: Option<String> = r.get(4)?;
    let raw_i64: i64 = r.get(5)?;
    let emitted_i64: i64 = r.get(6)?;
    let latency_i64: i64 = r.get(7)?;
    Ok((|| {
        let kind = TelemetryKind::parse(&kind_raw)
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "corrupt telemetry kind"))?;
        let raw_tokens = u64::try_from(raw_i64)
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "negative raw_tokens"))?;
        let emitted_tokens = u64::try_from(emitted_i64)
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "negative emitted_tokens"))?;
        let latency_ms = u64::try_from(latency_i64)
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "negative latency_ms"))?;
        Ok(TelemetryRow {
            id,
            at,
            kind,
            backend,
            model,
            raw_tokens,
            emitted_tokens,
            latency_ms,
        })
    })())
}

#[cfg(test)]
#[allow(
    clippy::unwrap_used,
    clippy::expect_used,
    reason = "unit tests verify WAL sidecar retention, concurrency, and read-only safety"
)]
mod tests {
    use super::*;
    use crate::store::ensure_private_dir;

    fn project_dir() -> (tempfile::TempDir, PathBuf) {
        let tmp = tempfile::TempDir::new().unwrap();
        let dir = tmp.path().join("project");
        ensure_private_dir(&dir).unwrap();
        (tmp, dir)
    }

    fn event(kind: TelemetryKind, raw: u64, emitted: u64, ms: u64) -> TelemetryEventInput {
        TelemetryEventInput {
            kind,
            backend: "openrouter".to_owned(),
            model: Some("openai/gpt-6-luna".to_owned()),
            raw_tokens: raw,
            emitted_tokens: emitted,
            latency_ms: ms,
        }
    }

    #[test]
    fn missing_telemetry_db_reads_empty_without_creating_files() {
        let (_tmp, dir) = project_dir();
        let rows = load_telemetry_rows(&dir, None, None, true).unwrap();
        assert!(rows.is_empty());
        assert!(!telemetry_db_path(&dir).exists());
        assert!(!dir.join(TELEMETRY_LOCK_NAME).exists());
    }

    #[test]
    fn record_keeps_wal_sidecars_and_supports_filtering() {
        let (_tmp, dir) = project_dir();
        let db = telemetry_db_path(&dir);

        let r1 =
            record_telemetry(&dir, &event(TelemetryKind::Rerank, 3200, 1200, 400), 1000).unwrap();
        assert_eq!(r1.id, 1);
        assert!(
            sidecar_path(&db, "-wal").exists() && sidecar_path(&db, "-shm").exists(),
            "writable close must preserve WAL sidecars via SidecarKeeper"
        );

        let r2 =
            record_telemetry(&dir, &event(TelemetryKind::Extract, 10000, 900, 280), 2000).unwrap();
        assert_eq!(r2.id, 2);
        assert!(sidecar_path(&db, "-wal").exists() && sidecar_path(&db, "-shm").exists());

        let all = load_telemetry_rows(&dir, None, None, true).unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].id, 2);
        assert_eq!(all[1].id, 1);

        let only_extract =
            load_telemetry_rows(&dir, Some(TelemetryKind::Extract), None, true).unwrap();
        assert_eq!(only_extract.len(), 1);
        assert_eq!(only_extract[0].kind, TelemetryKind::Extract);

        let recent_only = load_telemetry_rows(&dir, None, Some(1500), true).unwrap();
        assert_eq!(recent_only.len(), 1);
        assert_eq!(recent_only[0].id, 2);
    }

    #[cfg(unix)]
    #[test]
    fn readonly_summary_works_when_project_dir_is_chmod_0500() {
        use std::os::unix::fs::PermissionsExt;

        let (_tmp, dir) = project_dir();
        record_telemetry(&dir, &event(TelemetryKind::Route, 4000, 300, 180), 5000).unwrap();

        fs::set_permissions(&dir, fs::Permissions::from_mode(0o500)).unwrap();
        let res = load_telemetry_rows(&dir, None, None, true);
        // Restore writable perms before TempDir drops.
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();

        let rows = res.expect("read-only open should succeed with preserved WAL sidecars");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].raw_tokens, 4000);
    }

    fn write_batch(dir: &Path, worker: u64) {
        for i in 0..8_u64 {
            record_telemetry(
                dir,
                &event(TelemetryKind::CiSlice, 1000 + i, 100, 5 + worker),
                10_000 + (worker * 100 + i) as i64,
            )
            .unwrap();
        }
    }

    #[test]
    fn concurrent_writers_lose_no_events() {
        let (_tmp, dir) = project_dir();
        std::thread::scope(|scope| {
            for t in 0..4_u64 {
                let dir = &dir;
                scope.spawn(move || write_batch(dir, t));
            }
        });
        let rows = load_telemetry_rows(&dir, None, None, true).unwrap();
        assert_eq!(rows.len(), 32);
    }

    #[test]
    fn rejects_secrets_and_corrupt_application_id() {
        let (_tmp, dir) = project_dir();
        let mut bad = event(TelemetryKind::Extract, 100, 10, 5);
        bad.backend = "ghp_1234567890abcdefghijklmnop".to_owned();
        assert_eq!(
            record_telemetry(&dir, &bad, 100).unwrap_err().code,
            ErrorCode::SecretBlocked
        );
        assert!(!telemetry_db_path(&dir).exists());

        let db = telemetry_db_path(&dir);
        drop(open_private_file_create(&db, true).unwrap());
        Connection::open(&db)
            .unwrap()
            .pragma_update(None, "application_id", 0x1122_3344_i32)
            .unwrap();
        assert_eq!(
            load_telemetry_rows(&dir, None, None, false)
                .unwrap_err()
                .code,
            ErrorCode::Corrupt
        );
    }
}
