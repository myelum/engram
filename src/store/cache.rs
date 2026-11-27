//! Per-worktree disposable code cache (`cache.db`): schema, lifecycle-locked open/rebuild,
//! metadata watermarks, verified blob-scoped symbol reads, and generation-fenced removal.

use std::fs::{self, File, OpenOptions};
use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{Connection, OpenFlags, OptionalExtension, TransactionBehavior, params};
use uuid::Uuid;

use crate::contract::{DomainError, ErrorCode};
use crate::store::{
    ensure_private_dir, open_private_file_create, verify_db_and_sidecars, verify_private_path,
};

/// SQLite `PRAGMA application_id` identifying a disposable worktree `cache.db` (`"ECAC"`).
pub const CACHE_APPLICATION_ID: i32 = 0x4543_4143;

/// Current cache schema format version; mismatch triggers a clean rebuild.
pub const CACHE_FORMAT_VERSION: i32 = 2;

/// Maximum outline payload budget per worktree cache (256 MiB, `ARCHITECTURE.md:163`).
pub const MAX_CACHE_PAYLOAD_BYTES: i64 = 256 * 1024 * 1024;

/// Maximum total DB + WAL file bytes before skipping cache writes under disk pressure.
pub const MAX_CACHE_DISK_BYTES: u64 = 384 * 1024 * 1024;

const CACHE_SCHEMA_SQL: &str = r#"
CREATE TABLE cache_meta (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    project_id TEXT NOT NULL,
    root_id TEXT NOT NULL,
    format_version INTEGER NOT NULL,
    incarnation TEXT NOT NULL,
    generation INTEGER NOT NULL,
    next_file_gen INTEGER NOT NULL,
    discovery_phase TEXT NOT NULL,
    discovery_cursor TEXT NOT NULL,
    baseline_id TEXT NOT NULL
) STRICT;

CREATE TABLE files (
    path_key TEXT PRIMARY KEY,
    display_path TEXT NOT NULL,
    handle_identity TEXT NOT NULL,
    size INTEGER NOT NULL,
    mtime_ns INTEGER NOT NULL,
    index_oid TEXT,
    blob_id TEXT NOT NULL,
    parser_version INTEGER NOT NULL,
    state TEXT NOT NULL,
    file_gen INTEGER NOT NULL,
    indexed_at INTEGER NOT NULL,
    payload_bytes INTEGER NOT NULL
) STRICT;

CREATE INDEX idx_files_lru ON files(indexed_at ASC, path_key ASC);

CREATE TABLE symbols (
    rowid INTEGER PRIMARY KEY,
    path_key TEXT NOT NULL REFERENCES files(path_key) ON DELETE CASCADE,
    blob_id TEXT NOT NULL,
    parser_version INTEGER NOT NULL,
    kind TEXT NOT NULL,
    is_call INTEGER NOT NULL CHECK (is_call IN (0, 1)),
    name TEXT NOT NULL,
    enclosing_symbol TEXT,
    signature TEXT NOT NULL,
    first_line INTEGER NOT NULL,
    last_line INTEGER NOT NULL,
    ordinal INTEGER NOT NULL,
    UNIQUE (path_key, blob_id, kind, name, first_line, ordinal)
) STRICT;

CREATE INDEX idx_symbols_path ON symbols(path_key, blob_id, parser_version, first_line, ordinal);
CREATE INDEX idx_symbols_name ON symbols(name, is_call, path_key, first_line);

CREATE VIRTUAL TABLE symbol_fts USING fts5(
    name,
    signature,
    content='symbols',
    content_rowid='rowid',
    tokenize="unicode61 tokenchars '_'"
);

CREATE TRIGGER symbols_ai AFTER INSERT ON symbols BEGIN
    INSERT INTO symbol_fts(rowid, name, signature) VALUES (new.rowid, new.name, new.signature);
END;

CREATE TRIGGER symbols_ad AFTER DELETE ON symbols BEGIN
    INSERT INTO symbol_fts(symbol_fts, rowid, name, signature)
    VALUES ('delete', old.rowid, old.name, old.signature);
END;

CREATE TRIGGER symbols_au AFTER UPDATE ON symbols BEGIN
    INSERT INTO symbol_fts(symbol_fts, rowid, name, signature)
    VALUES ('delete', old.rowid, old.name, old.signature);
    INSERT INTO symbol_fts(rowid, name, signature) VALUES (new.rowid, new.name, new.signature);
END;
"#;

/// Metadata snapshot of a worktree `cache.db`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CacheMeta {
    pub project_id: String,
    pub root_id: String,
    pub incarnation: String,
    pub generation: u64,
    pub discovery_phase: String,
    pub discovery_cursor: String,
    pub baseline_id: String,
}

/// Cached metadata for one indexed file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CachedFileRow {
    pub path_key: String,
    pub display_path: String,
    pub handle_identity: String,
    pub size: i64,
    pub mtime_ns: i64,
    pub index_oid: Option<String>,
    pub blob_id: String,
    pub parser_version: i64,
    pub state: String,
    pub file_gen: u64,
    pub indexed_at: i64,
    pub payload_bytes: i64,
}

/// One symbol row to publish or read from `cache.db`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CachedSymbolRow {
    pub rowid: i64,
    pub path_key: String,
    pub blob_id: String,
    pub parser_version: i64,
    pub kind: String,
    pub is_call: bool,
    pub name: String,
    pub enclosing_symbol: Option<String>,
    pub signature: String,
    pub first_line: u32,
    pub last_line: u32,
    pub ordinal: u32,
}

/// Candidate returned by exact/FTS lookup in `cache.db`.
#[derive(Debug, Clone, PartialEq)]
pub struct SearchCandidate {
    pub exact_match: bool,
    pub bm25_score: f64,
    pub symbol: CachedSymbolRow,
}

/// Outcome of opening or rebuilding a worktree cache without disturbing live readers/writers.
pub enum CacheOpenResult {
    Ready(WorktreeCache),
    NeedsRebuild,
    Busy,
}

/// Isolated connection owning only one worktree's disposable `cache.db` and its shared lifecycle lock.
pub struct WorktreeCache {
    pub(super) conn: Connection,
    pub(super) db_path: PathBuf,
    _lifecycle_lock: File,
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
            CacheLockOutcome::Missing => return Ok(CacheOpenResult::NeedsRebuild),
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

    /// Reads the current `cache_meta` row.
    pub fn read_meta(&self) -> Result<CacheMeta, DomainError> {
        read_meta_conn(&self.conn)
    }

    /// Updates the persisted discovery watermark; skips cleanly if DB is busy.
    pub fn update_discovery_watermark(
        &mut self,
        phase: &str,
        cursor: &str,
        baseline_id: &str,
    ) -> Result<bool, DomainError> {
        let tx = match self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
        {
            Ok(tx) => tx,
            Err(err) if is_sqlite_busy(&err) => return Ok(false),
            Err(_) => {
                return Err(DomainError::new(
                    ErrorCode::IoError,
                    "cache watermark tx failed",
                ));
            }
        };
        tx.execute(
            "UPDATE cache_meta SET discovery_phase = ?1, discovery_cursor = ?2, baseline_id = ?3 WHERE singleton = 1",
            params![phase, cursor, baseline_id],
        )
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed updating watermark"))?;
        tx.commit()
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed committing watermark"))?;
        Ok(true)
    }

    /// Reads cached file metadata for one `path_key`.
    pub fn get_file(&self, path_key: &str) -> Result<Option<CachedFileRow>, DomainError> {
        self.conn
            .query_row(
                "SELECT path_key, display_path, handle_identity, size, mtime_ns, index_oid, blob_id, parser_version, state, file_gen, indexed_at, payload_bytes
                 FROM files WHERE path_key = ?1",
                params![path_key],
                |r| {
                    let fg: i64 = r.get(9)?;
                    Ok(CachedFileRow {
                        path_key: r.get(0)?,
                        display_path: r.get(1)?,
                        handle_identity: r.get(2)?,
                        size: r.get(3)?,
                        mtime_ns: r.get(4)?,
                        index_oid: r.get(5)?,
                        blob_id: r.get(6)?,
                        parser_version: r.get(7)?,
                        state: r.get(8)?,
                        file_gen: u64::try_from(fg).unwrap_or(0),
                        indexed_at: r.get(10)?,
                        payload_bytes: r.get(11)?,
                    })
                },
            )
            .optional()
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed reading cached file row"))
    }

    /// Lists symbols for `(path_key, blob_id, parser_version)` atomically inside one deferred
    /// snapshot transaction, returning `Ok(None)` if the file row does not match `(blob_id, parser_version)`.
    pub fn list_verified_file_symbols(
        &mut self,
        path_key: &str,
        blob_id: &str,
        parser_version: i64,
        include_calls: bool,
    ) -> Result<Option<Vec<CachedSymbolRow>>, DomainError> {
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Deferred)
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed starting cache read tx"))?;
        let matched: Option<i64> = tx
            .query_row(
                "SELECT 1 FROM files WHERE path_key = ?1 AND blob_id = ?2 AND parser_version = ?3",
                params![path_key, blob_id, parser_version],
                |r| r.get(0),
            )
            .optional()
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed verifying cached file"))?;
        if matched.is_none() {
            return Ok(None);
        }
        let sql = if include_calls {
            "SELECT rowid, path_key, blob_id, parser_version, kind, is_call, name, enclosing_symbol, signature, first_line, last_line, ordinal
             FROM symbols WHERE path_key = ?1 AND blob_id = ?2 AND parser_version = ?3
             ORDER BY first_line ASC, ordinal ASC, rowid ASC"
        } else {
            "SELECT rowid, path_key, blob_id, parser_version, kind, is_call, name, enclosing_symbol, signature, first_line, last_line, ordinal
             FROM symbols WHERE path_key = ?1 AND blob_id = ?2 AND parser_version = ?3 AND is_call = 0
             ORDER BY first_line ASC, ordinal ASC, rowid ASC"
        };
        let mut stmt = tx
            .prepare(sql)
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed preparing symbol list"))?;
        let rows = stmt
            .query_map(
                params![path_key, blob_id, parser_version],
                decode_symbol_row,
            )
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed querying symbols"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed decoding symbols"))?;
        Ok(Some(rows))
    }

    /// Removes a file from cache ONLY if its current `file_gen` matches `expected_file_gen`,
    /// preventing a stale worker from deleting a newer writer's publish.
    pub fn remove_file_fenced(
        &mut self,
        path_key: &str,
        expected_file_gen: u64,
    ) -> Result<bool, DomainError> {
        let tx = match self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
        {
            Ok(tx) => tx,
            Err(err) if is_sqlite_busy(&err) => return Ok(false),
            Err(_) => {
                return Err(DomainError::new(
                    ErrorCode::IoError,
                    "cache remove tx failed",
                ));
            }
        };
        let deleted = tx
            .execute(
                "DELETE FROM files WHERE path_key = ?1 AND file_gen = ?2",
                params![
                    path_key,
                    i64::try_from(expected_file_gen).unwrap_or(i64::MAX)
                ],
            )
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed fenced file delete"))?;
        if deleted > 0 {
            tx.execute(
                "UPDATE cache_meta SET generation = generation + 1, next_file_gen = next_file_gen + 1 WHERE singleton = 1",
                [],
            )
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed bumping cache generation"))?;
        }
        tx.commit()
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed committing cache remove"))?;
        Ok(deleted > 0)
    }

    /// Lists all cached `(path_key, file_gen)` pairs for fenced cleanup of deleted files.
    pub fn list_cached_path_gens(&self) -> Result<Vec<(String, u64)>, DomainError> {
        let mut stmt = self
            .conn
            .prepare("SELECT path_key, file_gen FROM files ORDER BY path_key ASC")
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed preparing cached paths"))?;
        let rows = stmt
            .query_map([], |r| {
                let p: String = r.get(0)?;
                let fg: i64 = r.get(1)?;
                Ok((p, u64::try_from(fg).unwrap_or(0)))
            })
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed querying cached paths"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed decoding cached paths"))?;
        Ok(rows)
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
    let fts_ok = conn
        .execute(
            "INSERT INTO symbol_fts(symbol_fts, rank) VALUES('integrity-check', 1)",
            [],
        )
        .is_ok();
    sym_ok && fts_ok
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
    let conn = match Connection::open_with_flags(db_path, flags) {
        Ok(c) => c,
        Err(e) if is_sqlite_busy(&e) => return Ok(CacheOpenResult::Busy),
        Err(_) => return Ok(CacheOpenResult::NeedsRebuild),
    };
    if conn.busy_timeout(Duration::from_millis(0)).is_err() {
        return Ok(CacheOpenResult::NeedsRebuild);
    }
    if let Err(e) = conn.execute_batch("PRAGMA foreign_keys = ON;") {
        return Ok(if is_sqlite_busy(&e) {
            CacheOpenResult::Busy
        } else {
            CacheOpenResult::NeedsRebuild
        });
    }
    let app_id: Result<i32, _> = conn.pragma_query_value(None, "application_id", |r| r.get(0));
    match app_id {
        Ok(id) if id == CACHE_APPLICATION_ID => {}
        Err(ref e) if is_sqlite_busy(e) => return Ok(CacheOpenResult::Busy),
        _ => return Ok(CacheOpenResult::NeedsRebuild),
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
                _lifecycle_lock: lock_file,
            }))
        }
        Err(ref e) if is_sqlite_busy(e) => Ok(CacheOpenResult::Busy),
        _ => Ok(CacheOpenResult::NeedsRebuild),
    }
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

pub(super) fn read_meta_conn(conn: &Connection) -> Result<CacheMeta, DomainError> {
    conn.query_row(
        "SELECT project_id, root_id, incarnation, generation, discovery_phase, discovery_cursor, baseline_id
         FROM cache_meta WHERE singleton = 1",
        [],
        |r| {
            let gen_i64: i64 = r.get(3)?;
            Ok(CacheMeta {
                project_id: r.get(0)?,
                root_id: r.get(1)?,
                incarnation: r.get(2)?,
                generation: u64::try_from(gen_i64).unwrap_or(1),
                discovery_phase: r.get(4)?,
                discovery_cursor: r.get(5)?,
                baseline_id: r.get(6)?,
            })
        },
    )
    .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed reading cache_meta"))
}

pub(super) fn decode_symbol_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<CachedSymbolRow> {
    let is_call_int: i32 = r.get(5)?;
    let first: i64 = r.get(9)?;
    let last: i64 = r.get(10)?;
    let ord: i64 = r.get(11)?;
    Ok(CachedSymbolRow {
        rowid: r.get(0)?,
        path_key: r.get(1)?,
        blob_id: r.get(2)?,
        parser_version: r.get(3)?,
        kind: r.get(4)?,
        is_call: is_call_int != 0,
        name: r.get(6)?,
        enclosing_symbol: r.get(7)?,
        signature: r.get(8)?,
        first_line: u32::try_from(first).unwrap_or(1),
        last_line: u32::try_from(last).unwrap_or(1),
        ordinal: u32::try_from(ord).unwrap_or(0),
    })
}

pub use crate::store::cache_ops::build_escaped_fts_query;

/// Returns true when a rusqlite error is SQLite `BUSY` or `LOCKED`.
#[must_use]
pub fn is_sqlite_busy(err: &rusqlite::Error) -> bool {
    matches!(
        err.sqlite_error_code(),
        Some(rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked)
    )
}
