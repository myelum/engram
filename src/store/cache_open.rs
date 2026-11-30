//! Lifecycle of a worktree `cache.db`: lock-fenced open, health recheck and quiesced rebuild.

use std::fs::{self, File, OpenOptions};
use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{Connection, OpenFlags, params};
use uuid::Uuid;

use crate::contract::{DomainError, ErrorCode};
use crate::store::cache::{
    CACHE_APPLICATION_ID, CACHE_FORMAT_VERSION, WorktreeCache, is_sqlite_busy,
};
use crate::store::cache_rows::CACHE_SCHEMA_SQL;
use crate::store::ledger::SidecarKeeper;
use crate::store::{
    ensure_private_dir, open_private_file_create, verify_db_and_sidecars, verify_private_path,
};

/// Outcome of opening or rebuilding a worktree cache without disturbing live readers/writers.
pub enum CacheOpenResult {
    Ready(WorktreeCache),
    NeedsRebuild,
    Busy,
    /// A read-only open that the environment blocks: the cache may be sound but unreadable here.
    Unreadable(DomainError),
}

impl WorktreeCache {
    /// Opens an existing `cache.db` under a shared lifecycle lock (`cache.lock`), never unlinking
    /// files in use and distinguishing transient `Busy` from `NeedsRebuild` (`ARCHITECTURE.md:77, 172`).
    pub fn open_existing(
        db_path: &Path,
        project_id: &str,
        root_id: &str,
        read_only: bool,
    ) -> Result<CacheOpenResult, DomainError> {
        let Some(parent) = db_path.parent() else {
            return Ok(CacheOpenResult::NeedsRebuild);
        };
        if !parent.exists() || !db_path.exists() {
            return Ok(CacheOpenResult::NeedsRebuild);
        }
        let lock_file = match acquire_cache_lock_shared(parent, read_only)? {
            CacheLockOutcome::Locked(f) => f,
            CacheLockOutcome::Missing => {
                return Ok(CacheOpenResult::Unreadable(unreadable_cache_error(
                    "cache.lock is missing and read-only mode creates no files",
                )));
            }
            CacheLockOutcome::Busy => return Ok(CacheOpenResult::Busy),
        };
        if !db_path.exists() {
            return Ok(CacheOpenResult::NeedsRebuild);
        }
        verify_db_and_sidecars(db_path)?;
        open_and_check_handle(db_path, project_id, root_id, read_only, lock_file)
    }

    /// Acquires an exclusive lifecycle lock (`cache.lock`), double-checks whether a concurrent
    /// initializer already produced a valid cache, and otherwise rebuilds cleanly with a fresh
    /// incarnation UUID. Propagates `Busy`/privacy/I/O errors without deleting files.
    pub fn open_or_rebuild_quiesced(
        db_path: &Path,
        project_id: &str,
        root_id: &str,
    ) -> Result<CacheOpenResult, DomainError> {
        Self::rebuild_quiesced_inner(db_path, project_id, root_id, false)
    }

    /// Acquires exclusive `cache.lock` after a query-time `Corrupt` error, verifies table/FTS
    /// health (`integrity_check` + `symbols` + `symbols_fts`), and rebuilds only if damaged.
    pub fn rebuild_if_corrupt_quiesced(
        db_path: &Path,
        project_id: &str,
        root_id: &str,
    ) -> Result<CacheOpenResult, DomainError> {
        Self::rebuild_quiesced_inner(db_path, project_id, root_id, true)
    }

    fn rebuild_quiesced_inner(
        db_path: &Path,
        project_id: &str,
        root_id: &str,
        deep_verify: bool,
    ) -> Result<CacheOpenResult, DomainError> {
        let Some(parent) = db_path.parent() else {
            return Err(DomainError::new(
                ErrorCode::IoError,
                "invalid cache path without parent",
            ));
        };
        ensure_private_dir(parent)?;
        let lock_path = parent.join("cache.lock");
        let lock_file = open_cache_lock_file(&lock_path, false)?;
        if lock_file.try_lock().is_err() {
            return Ok(CacheOpenResult::Busy);
        }

        // Double-check under exclusive lock: only unlink on confirmed incompatibility or corruption.
        match recheck_existing_cache_locked(db_path, &lock_path, project_id, root_id, deep_verify)?
        {
            LockedRecheck::Healthy => {
                drop(lock_file);
                return Self::open_existing(db_path, project_id, root_id, false);
            }
            LockedRecheck::Busy => return Ok(CacheOpenResult::Busy),
            LockedRecheck::Rebuild => {}
        }

        // Safe to replace because exclusive `cache.lock` proves no live handles exist.
        for suffix in ["", "-wal", "-shm"] {
            let p = PathBuf::from(format!("{}{}", db_path.to_string_lossy(), suffix));
            if p.exists() {
                let _ = fs::remove_file(&p);
            }
        }
        let _pre = open_private_file_create(db_path, true)?;
        drop(_pre);

        let conn = Connection::open_with_flags(
            db_path,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed creating worktree cache.db"))?;
        conn.busy_timeout(Duration::from_millis(0))
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed setting cache timeout"))?;
        conn.execute_batch(
            "PRAGMA foreign_keys = ON;\
             PRAGMA journal_mode = WAL;\
             PRAGMA synchronous = FULL;\
             PRAGMA wal_autocheckpoint = 1000;",
        )
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed setting cache PRAGMAs"))?;
        conn.execute_batch(CACHE_SCHEMA_SQL).map_err(|_| {
            DomainError::new(ErrorCode::IoError, "failed initializing cache schema")
        })?;
        conn.pragma_update(None, "application_id", CACHE_APPLICATION_ID)
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed setting cache app_id"))?;
        conn.pragma_update(None, "user_version", CACHE_FORMAT_VERSION)
            .map_err(|_| {
                DomainError::new(ErrorCode::IoError, "failed setting cache user_version")
            })?;

        let incarnation = Uuid::new_v4().hyphenated().to_string();
        conn.execute(
            "INSERT INTO cache_meta (singleton, project_id, root_id, format_version, incarnation, generation, next_file_gen, discovery_phase, discovery_cursor, baseline_id)
             VALUES (1, ?1, ?2, ?3, ?4, 1, 1, 'tracked', '', '')",
            params![project_id, root_id, CACHE_FORMAT_VERSION, incarnation],
        )
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed inserting cache_meta"))?;
        drop(conn);
        drop(lock_file);

        Self::open_existing(db_path, project_id, root_id, false)
    }
}

enum LockedRecheck {
    Healthy,
    Busy,
    Rebuild,
}

fn recheck_existing_cache_locked(
    db_path: &Path,
    lock_path: &Path,
    project_id: &str,
    root_id: &str,
    deep_verify: bool,
) -> Result<LockedRecheck, DomainError> {
    if !db_path.exists() {
        return Ok(LockedRecheck::Rebuild);
    }
    if let Err(err) = verify_db_and_sidecars(db_path) {
        return if err.code == ErrorCode::Corrupt {
            Ok(LockedRecheck::Rebuild)
        } else {
            Err(err)
        };
    }
    let check_lock = open_cache_lock_file(lock_path, false)?;
    match open_and_check_handle(db_path, project_id, root_id, false, check_lock)? {
        CacheOpenResult::Ready(c) => {
            let healthy = !deep_verify || verify_cache_tables_healthy(&c.conn);
            Ok(if healthy {
                LockedRecheck::Healthy
            } else {
                LockedRecheck::Rebuild
            })
        }
        CacheOpenResult::Busy => Ok(LockedRecheck::Busy),
        CacheOpenResult::NeedsRebuild => Ok(LockedRecheck::Rebuild),
        // Only read-only opens report this; never unlink on it.
        CacheOpenResult::Unreadable(err) => Err(err),
    }
}

enum CacheLockOutcome {
    Locked(File),
    Missing,
    Busy,
}

fn verify_cache_tables_healthy(conn: &Connection) -> bool {
    let quick_ok = conn
        .query_row("PRAGMA quick_check", [], |r| r.get::<_, String>(0))
        .is_ok_and(|s| s == "ok");
    if !quick_ok {
        return false;
    }
    let sym_ok = conn
        .query_row("SELECT COUNT(*) FROM symbols", [], |r| r.get::<_, i64>(0))
        .is_ok();
    let call_ok = conn
        .query_row("SELECT COUNT(*) FROM call_sites", [], |r| {
            r.get::<_, i64>(0)
        })
        .is_ok();
    let fts_ok = conn
        .execute(
            "INSERT INTO symbol_fts(symbol_fts, rank) VALUES('integrity-check', 1)",
            [],
        )
        .is_ok();
    sym_ok && call_ok && fts_ok
}

fn open_and_check_handle(
    db_path: &Path,
    project_id: &str,
    root_id: &str,
    read_only: bool,
    lock_file: File,
) -> Result<CacheOpenResult, DomainError> {
    let flags = if read_only {
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX
    } else {
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX
    };
    // Declared before `conn`, so a failed open also closes the connection first.
    let sidecars = (!read_only).then(|| SidecarKeeper::new(db_path));
    let conn = match Connection::open_with_flags(db_path, flags) {
        Ok(c) => c,
        Err(e) => return Ok(open_failure(&e, read_only)),
    };
    if conn.busy_timeout(Duration::from_millis(0)).is_err() {
        return Ok(CacheOpenResult::NeedsRebuild);
    }
    if let Err(e) = conn.execute_batch("PRAGMA foreign_keys = ON;") {
        return Ok(open_failure(&e, read_only));
    }
    let app_id: Result<i32, _> = conn.pragma_query_value(None, "application_id", |r| r.get(0));
    match app_id {
        Ok(id) if id == CACHE_APPLICATION_ID => {}
        Ok(_) => return Ok(CacheOpenResult::NeedsRebuild),
        Err(e) => return Ok(open_failure(&e, read_only)),
    }
    let meta_ok: Result<(String, String, i32), _> = conn.query_row(
        "SELECT project_id, root_id, format_version FROM cache_meta WHERE singleton = 1",
        [],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    );
    match meta_ok {
        Ok((pid, rid, fmt))
            if pid == project_id && rid == root_id && fmt == CACHE_FORMAT_VERSION =>
        {
            Ok(CacheOpenResult::Ready(WorktreeCache {
                conn,
                db_path: db_path.to_path_buf(),
                _sidecars: sidecars,
                _lifecycle_lock: lock_file,
            }))
        }
        Ok(_) => Ok(CacheOpenResult::NeedsRebuild),
        Err(e) => Ok(open_failure(&e, read_only)),
    }
}

/// Maps a failed open or first read: contention is `Busy`; a read-only open blocked by the
/// environment is `Unreadable`; anything else means the content must be rebuilt.
fn open_failure(err: &rusqlite::Error, read_only: bool) -> CacheOpenResult {
    use rusqlite::ErrorCode::{CannotOpen, PermissionDenied, ReadOnly, SystemIoFailure};

    if is_sqlite_busy(err) {
        return CacheOpenResult::Busy;
    }
    let is_blocked = matches!(
        err.sqlite_error_code(),
        Some(CannotOpen | PermissionDenied | ReadOnly | SystemIoFailure)
    );
    if read_only && is_blocked {
        return CacheOpenResult::Unreadable(unreadable_cache_error(
            "SQLite cannot open it (missing -wal/-shm, permissions or I/O)",
        ));
    }
    CacheOpenResult::NeedsRebuild
}

/// The error read-only callers surface instead of an empty result.
fn unreadable_cache_error(cause: &str) -> DomainError {
    DomainError::new(
        ErrorCode::IoError,
        format!(
            "worktree cache.db cannot be read: {cause}; run `engram index` once with a writable \
             data directory"
        ),
    )
}

fn acquire_cache_lock_shared(
    parent: &Path,
    read_only: bool,
) -> Result<CacheLockOutcome, DomainError> {
    let lock_path = parent.join("cache.lock");
    if read_only && !lock_path.exists() {
        // Read-only mode never creates files AND never bypasses the lifecycle lock!
        return Ok(CacheLockOutcome::Missing);
    }
    let file = open_cache_lock_file(&lock_path, read_only)?;
    if file.try_lock_shared().is_err() {
        return Ok(CacheLockOutcome::Busy);
    }
    Ok(CacheLockOutcome::Locked(file))
}

fn open_cache_lock_file(lock_path: &Path, read_only: bool) -> Result<File, DomainError> {
    let mut opts = OpenOptions::new();
    opts.read(true);
    if !read_only {
        opts.write(true).create(true).truncate(false);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
    }
    let file = opts
        .open(lock_path)
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed opening cache.lock"))?;
    verify_private_path(lock_path, false)?;
    Ok(file)
}
