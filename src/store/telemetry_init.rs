//! Atomic staged initialization and incomplete-file recovery for `<project_dir>/telemetry.db`.

use std::fs::{self, File};
use std::io::ErrorKind;
use std::path::Path;
use std::time::Duration;

use rusqlite::{Connection, OpenFlags, TransactionBehavior};
use uuid::Uuid;

use crate::contract::{DomainError, ErrorCode};
use crate::store::ledger::keep_sidecars;
use crate::store::ledger_init::sidecar_path;
use crate::store::sidecars::open_staged_immutable_sqlite;
use crate::store::telemetry::{
    TELEMETRY_APPLICATION_ID, TELEMETRY_SCHEMA_SQL, TELEMETRY_SCHEMA_VERSION,
    configure_writable_wal,
};
use crate::store::{
    open_lock_file, open_private_file_create, set_private_file_mode, sync_dir,
    verify_db_and_sidecars, verify_private_path,
};

pub(super) fn ensure_telemetry_db_initialized(
    db_path: &Path,
    lock_path: &Path,
) -> Result<(), DomainError> {
    match fs::symlink_metadata(db_path) {
        Ok(meta) if meta.is_file() && meta.len() > 0 => return Ok(()),
        Ok(meta) if !meta.is_file() => {
            verify_private_path(db_path, false)?;
            return Ok(());
        }
        Ok(_) => {} // 0-byte leftover file: recover under exclusive lock.
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(_) => {
            return Err(DomainError::new(
                ErrorCode::IoError,
                "failed checking telemetry.db existence",
            ));
        }
    }
    stage_and_publish_telemetry_db(db_path, lock_path)
}

/// Atomically stages a private `0600` telemetry DB under the exclusive lock and publishes it via
/// rename only after schema initialization and WAL checkpoint succeed. Also safely recovers a
/// 0-byte or uninitialized-schema leftover file under the same exclusive lock.
pub(super) fn stage_and_publish_telemetry_db(
    db_path: &Path,
    lock_path: &Path,
) -> Result<(), DomainError> {
    let lock = open_lock_file(lock_path, false)?;
    lock.lock().map_err(|_| {
        DomainError::new(
            ErrorCode::Busy,
            "telemetry lock held exclusively; retry shortly",
        )
    })?;

    match fs::symlink_metadata(db_path) {
        Ok(meta) => {
            verify_private_path(db_path, false)?;
            if meta.len() > 0 {
                verify_db_and_sidecars(db_path)?;
                if !is_incomplete_telemetry_file(db_path) {
                    return Ok(());
                }
            }
            remove_db_and_sidecars(db_path);
        }
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(_) => {
            return Err(DomainError::new(
                ErrorCode::IoError,
                "failed re-checking telemetry.db under lock",
            ));
        }
    }

    let parent = db_path
        .parent()
        .ok_or_else(|| DomainError::new(ErrorCode::IoError, "invalid telemetry.db path"))?;
    let staged = parent.join(format!(".telemetry-init-{}.db", Uuid::new_v4()));
    drop(open_private_file_create(&staged, true)?);

    let prepared = build_staged_telemetry_db(&staged).and_then(|()| {
        remove_sidecars(&staged);
        verify_staged_standalone(&staged)?;
        File::open(&staged)
            .and_then(|f| f.sync_all())
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed syncing staged telemetry.db"))
    });
    if let Err(err) = prepared {
        remove_db_and_sidecars(&staged);
        return Err(err);
    }

    if fs::rename(&staged, db_path).is_err() {
        remove_db_and_sidecars(&staged);
        return Err(DomainError::new(
            ErrorCode::IoError,
            "failed publishing staged telemetry.db",
        ));
    }
    sync_dir(parent)?;
    keep_sidecars(db_path);
    for suffix in ["-wal", "-shm"] {
        let sc = sidecar_path(db_path, suffix);
        if sc.exists() {
            let _ = set_private_file_mode(&sc);
        }
    }
    drop(lock);
    Ok(())
}

/// Initializes the unpublished private (`0600`) staged database and checkpoints its WAL into the
/// main file. Intentionally omits `SidecarKeeper` on the temporary staging file so the writable
/// close flushes cleanly into one standalone file before atomic `fs::rename`; `keep_sidecars`
/// restores `-wal`/`-shm` on the published `telemetry.db` immediately after publish while still
/// holding the exclusive lock (matching `store::ledger_init::stage_and_publish_genesis_db`).
fn build_staged_telemetry_db(staged: &Path) -> Result<(), DomainError> {
    let mut conn = Connection::open_with_flags(
        staged,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed creating staged telemetry.db"))?;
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
    let (busy, log, checkpointed): (i64, i64, i64) = conn
        .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })
        .map_err(|_| {
            DomainError::new(
                ErrorCode::IoError,
                "failed checkpointing staged telemetry WAL",
            )
        })?;
    if busy != 0 || log != checkpointed {
        return Err(DomainError::new(
            ErrorCode::Busy,
            "staged telemetry WAL checkpoint was incomplete",
        ));
    }
    Ok(())
}

/// Verifies the standalone staged file via `mode=ro&immutable=1` after removing staged sidecars,
/// confirming `application_id`, `user_version`, and `elr_telemetry` exist in the main file before
/// atomic publish via `fs::rename`.
fn verify_staged_standalone(staged: &Path) -> Result<(), DomainError> {
    let conn = open_staged_immutable_sqlite(staged).map_err(|_| {
        DomainError::new(ErrorCode::IoError, "failed verifying staged telemetry.db")
    })?;
    let app_id: i32 = conn
        .pragma_query_value(None, "application_id", |r| r.get(0))
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "staged telemetry app_id unreadable"))?;
    let user_ver: i32 = conn
        .pragma_query_value(None, "user_version", |r| r.get(0))
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "staged telemetry version unreadable"))?;
    let has_table: i64 = conn
        .query_row(
            "SELECT count(*) FROM sqlite_schema WHERE type = 'table' AND name = 'elr_telemetry'",
            [],
            |r| r.get(0),
        )
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "staged telemetry schema unreadable"))?;
    if app_id != TELEMETRY_APPLICATION_ID || user_ver != TELEMETRY_SCHEMA_VERSION || has_table != 1
    {
        return Err(DomainError::new(
            ErrorCode::Corrupt,
            "staged telemetry.db failed standalone verification",
        ));
    }
    Ok(())
}

/// True only when an open SQLite DB has `application_id == 0`, `user_version == 0`, and zero
/// tables in `sqlite_schema` (a file left by an interrupted initialization, not a foreign DB).
pub(super) fn is_incomplete_telemetry_conn(conn: &Connection) -> bool {
    let app_id: Result<i32, _> = conn.pragma_query_value(None, "application_id", |r| r.get(0));
    let user_ver: Result<i32, _> = conn.pragma_query_value(None, "user_version", |r| r.get(0));
    let tables: Result<i64, _> = conn.query_row(
        "SELECT count(*) FROM sqlite_schema WHERE type = 'table'",
        [],
        |r| r.get(0),
    );
    matches!((app_id, user_ver, tables), (Ok(0), Ok(0), Ok(0)))
}

fn is_incomplete_telemetry_file(db_path: &Path) -> bool {
    Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .is_ok_and(|conn| is_incomplete_telemetry_conn(&conn))
}

fn remove_sidecars(db_path: &Path) {
    for suffix in ["-wal", "-shm"] {
        let _ = fs::remove_file(sidecar_path(db_path, suffix));
    }
}

pub(super) fn remove_db_and_sidecars(db_path: &Path) {
    let _ = fs::remove_file(db_path);
    remove_sidecars(db_path);
}
