//! Per-worktree disposable code cache (`cache.db`): separate connection/transaction,
//! zero busy-wait (`busy_timeout = 0`), FTS5 symbol index, and 256 MiB LRU eviction.

use std::fs;
use std::path::Path;
use std::time::Duration;

use rusqlite::{Connection, OpenFlags, OptionalExtension, TransactionBehavior, params};
use uuid::Uuid;

use crate::contract::{DomainError, ErrorCode};
use crate::store::{
    ensure_private_dir, file_size_or_zero, set_private_file_mode, verify_private_path,
};

/// SQLite `PRAGMA application_id` identifying a disposable worktree `cache.db` (`"ECAC"`).
pub const CACHE_APPLICATION_ID: i32 = 0x4543_4143;

/// Current cache schema format version; mismatch triggers a clean rebuild.
pub const CACHE_FORMAT_VERSION: i32 = 1;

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

CREATE INDEX idx_symbols_path ON symbols(path_key, first_line, ordinal);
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

/// Outcome of opening a worktree cache.
pub enum CacheOpenResult {
    Ready(WorktreeCache),
    NeedsRebuild,
}

/// Isolated connection owning only one worktree's disposable `cache.db`.
pub struct WorktreeCache {
    conn: Connection,
    db_path: std::path::PathBuf,
}

impl WorktreeCache {
    /// Opens an existing `cache.db` without writing; returns `NeedsRebuild` if missing, corrupt,
    /// or mismatched with `(project_id, root_id, CACHE_FORMAT_VERSION)`.
    pub fn open_existing(
        db_path: &Path,
        project_id: &str,
        root_id: &str,
        read_only: bool,
    ) -> Result<CacheOpenResult, DomainError> {
        if !db_path.exists() {
            return Ok(CacheOpenResult::NeedsRebuild);
        }
        verify_private_path(db_path, false)?;
        let flags = if read_only {
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX
        } else {
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX
        };
        let Ok(conn) = Connection::open_with_flags(db_path, flags) else {
            return Ok(CacheOpenResult::NeedsRebuild);
        };
        if conn.busy_timeout(Duration::from_millis(0)).is_err() {
            return Ok(CacheOpenResult::NeedsRebuild);
        }
        if conn.execute_batch("PRAGMA foreign_keys = ON;").is_err() {
            return Ok(CacheOpenResult::NeedsRebuild);
        }
        let app_id: Result<i32, _> = conn.pragma_query_value(None, "application_id", |r| r.get(0));
        if app_id.ok() != Some(CACHE_APPLICATION_ID) {
            return Ok(CacheOpenResult::NeedsRebuild);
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
                Ok(CacheOpenResult::Ready(Self {
                    conn,
                    db_path: db_path.to_path_buf(),
                }))
            }
            _ => Ok(CacheOpenResult::NeedsRebuild),
        }
    }

    /// Rebuilds a fresh `cache.db` with a brand-new random `incarnation` UUID.
    /// Removes corrupt/stale cache files and sidecars safely inside the worktree cache dir only.
    pub fn create_or_rebuild(
        db_path: &Path,
        project_id: &str,
        root_id: &str,
    ) -> Result<Self, DomainError> {
        let Some(parent) = db_path.parent() else {
            return Err(DomainError::new(
                ErrorCode::IoError,
                "invalid cache path without parent",
            ));
        };
        ensure_private_dir(parent)?;
        for suffix in ["", "-wal", "-shm"] {
            let p = Path::new(&format!("{}{}", db_path.to_string_lossy(), suffix)).to_path_buf();
            if p.exists() {
                let _ = fs::remove_file(&p);
            }
        }
        let conn = Connection::open_with_flags(
            db_path,
            OpenFlags::SQLITE_OPEN_READ_WRITE
                | OpenFlags::SQLITE_OPEN_CREATE
                | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed creating worktree cache.db"))?;
        set_private_file_mode(db_path)?;
        conn.busy_timeout(Duration::from_millis(0))
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed setting cache timeout"))?;
        conn.execute_batch(
            "PRAGMA foreign_keys = ON;\
             PRAGMA journal_mode = WAL;\
             PRAGMA synchronous = NORMAL;\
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
            "INSERT INTO cache_meta (singleton, project_id, root_id, format_version, incarnation, generation, discovery_phase, discovery_cursor, baseline_id)
             VALUES (1, ?1, ?2, ?3, ?4, 1, 'tracked', '', '')",
            params![project_id, root_id, CACHE_FORMAT_VERSION, incarnation],
        )
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed inserting cache_meta"))?;

        Ok(Self {
            conn,
            db_path: db_path.to_path_buf(),
        })
    }

    /// Reads the current `cache_meta` row.
    pub fn read_meta(&self) -> Result<CacheMeta, DomainError> {
        self.conn
            .query_row(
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

    /// Lists symbols for one `path_key` in source order (`first_line, ordinal, rowid`).
    pub fn list_file_symbols(
        &self,
        path_key: &str,
        include_calls: bool,
    ) -> Result<Vec<CachedSymbolRow>, DomainError> {
        let sql = if include_calls {
            "SELECT rowid, path_key, blob_id, parser_version, kind, is_call, name, enclosing_symbol, signature, first_line, last_line, ordinal
             FROM symbols WHERE path_key = ?1 ORDER BY first_line ASC, ordinal ASC, rowid ASC"
        } else {
            "SELECT rowid, path_key, blob_id, parser_version, kind, is_call, name, enclosing_symbol, signature, first_line, last_line, ordinal
             FROM symbols WHERE path_key = ?1 AND is_call = 0 ORDER BY first_line ASC, ordinal ASC, rowid ASC"
        };
        let mut stmt = self
            .conn
            .prepare(sql)
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed preparing symbol list"))?;
        let rows = stmt
            .query_map(params![path_key], decode_symbol_row)
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed querying symbols"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed decoding symbols"))?;
        Ok(rows)
    }

    /// Publishes one parsed file atomically against `expected_file_gen` (observed before parsing).
    /// Returns `Ok(Some(new_gen))` on publish, `Ok(None)` if skipped due to `BUSY`, disk pressure,
    /// or losing a generation race (`ARCHITECTURE.md:159, 163, 169`).
    pub fn publish_file_symbols(
        &mut self,
        expected_file_gen: Option<u64>,
        file: &CachedFileRow,
        symbols: &[CachedSymbolRow],
    ) -> Result<Option<u64>, DomainError> {
        let wal_str = format!("{}-wal", self.db_path.to_string_lossy());
        let total_disk = file_size_or_zero(&self.db_path) + file_size_or_zero(Path::new(&wal_str));
        if total_disk >= MAX_CACHE_DISK_BYTES {
            return Ok(None);
        }

        let tx = match self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
        {
            Ok(tx) => tx,
            Err(err) if is_sqlite_busy(&err) => return Ok(None),
            Err(_) => {
                return Err(DomainError::new(
                    ErrorCode::IoError,
                    "cache publish transaction failed",
                ));
            }
        };

        let current_fg: Option<i64> = tx
            .query_row(
                "SELECT file_gen FROM files WHERE path_key = ?1",
                params![file.path_key],
                |r| r.get(0),
            )
            .optional()
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed checking file_gen"))?;
        if current_fg.map(|v| u64::try_from(v).unwrap_or(0)) != expected_file_gen {
            return Ok(None);
        }

        evict_lru_if_needed(&tx, &file.path_key, file.payload_bytes)?;
        let next_root_gen = upsert_file_and_symbols_tx(&tx, current_fg, file, symbols)?;

        match tx.commit() {
            Ok(()) => Ok(Some(u64::try_from(next_root_gen).unwrap_or(1))),
            Err(err) if is_sqlite_busy(&err) => Ok(None),
            Err(_) => Err(DomainError::new(
                ErrorCode::IoError,
                "failed committing cache publish",
            )),
        }
    }

    /// Removes a deleted/unreadable/invalidated file from cache and advances `generation`.
    pub fn remove_file(&mut self, path_key: &str) -> Result<bool, DomainError> {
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
            .execute("DELETE FROM files WHERE path_key = ?1", params![path_key])
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed deleting cached file"))?;
        if deleted > 0 {
            tx.execute(
                "UPDATE cache_meta SET generation = generation + 1 WHERE singleton = 1",
                [],
            )
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed bumping cache generation"))?;
        }
        tx.commit()
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed committing cache remove"))?;
        Ok(deleted > 0)
    }

    /// Queries bounded symbol candidates (exact name hits first, then escaped literal FTS5 BM25
    /// weighted `name: 4.0, signature: 1.0`, declarations ahead of call sites, ties by binary
    /// `path_key, first_line, rowid`). Returns at most `max_candidates` (64).
    pub fn search_candidates(
        &self,
        query: &str,
        path_filter: Option<&str>,
        include_calls: bool,
        max_candidates: usize,
    ) -> Result<Vec<SearchCandidate>, DomainError> {
        let mut results: Vec<SearchCandidate> = Vec::new();
        let mut seen_rowids = std::collections::BTreeSet::new();

        for sym in self.query_exact_symbols(query, path_filter, include_calls, max_candidates)? {
            if seen_rowids.insert(sym.rowid) {
                results.push(SearchCandidate {
                    exact_match: true,
                    bm25_score: f64::NEG_INFINITY,
                    symbol: sym,
                });
            }
        }

        if results.len() < max_candidates
            && let Some(fts_query) = build_escaped_fts_query(query)
        {
            let remaining = max_candidates - results.len();
            let fts_hits =
                self.query_fts_symbols(&fts_query, path_filter, include_calls, remaining)?;
            append_fts_candidates(&mut results, &mut seen_rowids, fts_hits);
        }

        results.sort_by(|a, b| {
            a.symbol
                .is_call
                .cmp(&b.symbol.is_call)
                .then_with(|| b.exact_match.cmp(&a.exact_match))
                .then_with(|| a.bm25_score.total_cmp(&b.bm25_score))
                .then_with(|| {
                    a.symbol
                        .path_key
                        .as_bytes()
                        .cmp(b.symbol.path_key.as_bytes())
                })
                .then_with(|| a.symbol.first_line.cmp(&b.symbol.first_line))
                .then_with(|| a.symbol.rowid.cmp(&b.symbol.rowid))
        });
        results.truncate(max_candidates);
        Ok(results)
    }

    fn query_exact_symbols(
        &self,
        query: &str,
        path_filter: Option<&str>,
        include_calls: bool,
        max_candidates: usize,
    ) -> Result<Vec<CachedSymbolRow>, DomainError> {
        let exact_sql = match (path_filter.is_some(), include_calls) {
            (true, true) => {
                "SELECT rowid, path_key, blob_id, parser_version, kind, is_call, name, enclosing_symbol, signature, first_line, last_line, ordinal
                 FROM symbols WHERE name = ?1 AND path_key = ?2
                 ORDER BY is_call ASC, path_key ASC, first_line ASC, rowid ASC LIMIT ?3"
            }
            (true, false) => {
                "SELECT rowid, path_key, blob_id, parser_version, kind, is_call, name, enclosing_symbol, signature, first_line, last_line, ordinal
                 FROM symbols WHERE name = ?1 AND path_key = ?2 AND is_call = 0
                 ORDER BY path_key ASC, first_line ASC, rowid ASC LIMIT ?3"
            }
            (false, true) => {
                "SELECT rowid, path_key, blob_id, parser_version, kind, is_call, name, enclosing_symbol, signature, first_line, last_line, ordinal
                 FROM symbols WHERE name = ?1
                 ORDER BY is_call ASC, path_key ASC, first_line ASC, rowid ASC LIMIT ?2"
            }
            (false, false) => {
                "SELECT rowid, path_key, blob_id, parser_version, kind, is_call, name, enclosing_symbol, signature, first_line, last_line, ordinal
                 FROM symbols WHERE name = ?1 AND is_call = 0
                 ORDER BY path_key ASC, first_line ASC, rowid ASC LIMIT ?2"
            }
        };
        let lim = i64::try_from(max_candidates).unwrap_or(64);
        let mut stmt = self
            .conn
            .prepare(exact_sql)
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "exact search prepare failed"))?;
        let mapped = if let Some(pf) = path_filter {
            stmt.query_map(params![query, pf, lim], decode_symbol_row)
        } else {
            stmt.query_map(params![query, lim], decode_symbol_row)
        }
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "exact search query failed"))?;
        mapped
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "exact row decode failed"))
    }

    fn query_fts_symbols(
        &self,
        fts_query: &str,
        path_filter: Option<&str>,
        include_calls: bool,
        remaining: usize,
    ) -> Result<Vec<(CachedSymbolRow, f64)>, DomainError> {
        let fts_sql = match (path_filter.is_some(), include_calls) {
            (true, true) => {
                "SELECT s.rowid, s.path_key, s.blob_id, s.parser_version, s.kind, s.is_call, s.name, s.enclosing_symbol, s.signature, s.first_line, s.last_line, s.ordinal,
                        bm25(symbol_fts, 4.0, 1.0) AS score
                 FROM symbol_fts JOIN symbols s ON s.rowid = symbol_fts.rowid
                 WHERE symbol_fts MATCH ?1 AND s.path_key = ?2
                 ORDER BY s.is_call ASC, score ASC, s.path_key ASC, s.first_line ASC, s.rowid ASC LIMIT ?3"
            }
            (true, false) => {
                "SELECT s.rowid, s.path_key, s.blob_id, s.parser_version, s.kind, s.is_call, s.name, s.enclosing_symbol, s.signature, s.first_line, s.last_line, s.ordinal,
                        bm25(symbol_fts, 4.0, 1.0) AS score
                 FROM symbol_fts JOIN symbols s ON s.rowid = symbol_fts.rowid
                 WHERE symbol_fts MATCH ?1 AND s.path_key = ?2 AND s.is_call = 0
                 ORDER BY score ASC, s.path_key ASC, s.first_line ASC, s.rowid ASC LIMIT ?3"
            }
            (false, true) => {
                "SELECT s.rowid, s.path_key, s.blob_id, s.parser_version, s.kind, s.is_call, s.name, s.enclosing_symbol, s.signature, s.first_line, s.last_line, s.ordinal,
                        bm25(symbol_fts, 4.0, 1.0) AS score
                 FROM symbol_fts JOIN symbols s ON s.rowid = symbol_fts.rowid
                 WHERE symbol_fts MATCH ?1
                 ORDER BY s.is_call ASC, score ASC, s.path_key ASC, s.first_line ASC, s.rowid ASC LIMIT ?2"
            }
            (false, false) => {
                "SELECT s.rowid, s.path_key, s.blob_id, s.parser_version, s.kind, s.is_call, s.name, s.enclosing_symbol, s.signature, s.first_line, s.last_line, s.ordinal,
                        bm25(symbol_fts, 4.0, 1.0) AS score
                 FROM symbol_fts JOIN symbols s ON s.rowid = symbol_fts.rowid
                 WHERE symbol_fts MATCH ?1 AND s.is_call = 0
                 ORDER BY score ASC, s.path_key ASC, s.first_line ASC, s.rowid ASC LIMIT ?2"
            }
        };
        let lim = i64::try_from(remaining).unwrap_or(64);
        let mut stmt = self
            .conn
            .prepare(fts_sql)
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "symbol FTS prepare failed"))?;
        let decode_scored = |r: &rusqlite::Row<'_>| -> rusqlite::Result<(CachedSymbolRow, f64)> {
            Ok((decode_symbol_row(r)?, r.get::<_, f64>(12)?))
        };
        let mapped = if let Some(pf) = path_filter {
            stmt.query_map(params![fts_query, pf, lim], decode_scored)
        } else {
            stmt.query_map(params![fts_query, lim], decode_scored)
        }
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "symbol FTS query failed"))?;
        mapped
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "FTS row decode failed"))
    }

    /// Lists all cached `path_key`s (used by discovery cleanup of deleted files).
    pub fn list_cached_paths(&self) -> Result<Vec<String>, DomainError> {
        let mut stmt = self
            .conn
            .prepare("SELECT path_key FROM files ORDER BY path_key ASC")
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed preparing cached paths"))?;
        let rows = stmt
            .query_map([], |r| r.get(0))
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed querying cached paths"))?
            .collect::<Result<Vec<String>, _>>()
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed decoding cached paths"))?;
        Ok(rows)
    }
}

fn append_fts_candidates(
    results: &mut Vec<SearchCandidate>,
    seen_rowids: &mut std::collections::BTreeSet<i64>,
    fts_hits: Vec<(CachedSymbolRow, f64)>,
) {
    for (sym, score) in fts_hits {
        if seen_rowids.insert(sym.rowid) {
            results.push(SearchCandidate {
                exact_match: false,
                bm25_score: score,
                symbol: sym,
            });
        }
    }
}

fn upsert_file_and_symbols_tx(
    tx: &rusqlite::Transaction<'_>,
    current_fg: Option<i64>,
    file: &CachedFileRow,
    symbols: &[CachedSymbolRow],
) -> Result<i64, DomainError> {
    let cur_root_gen: i64 = tx
        .query_row(
            "SELECT generation FROM cache_meta WHERE singleton = 1",
            [],
            |r| r.get(0),
        )
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "missing cache_meta"))?;
    let next_root_gen = cur_root_gen.saturating_add(1);
    let next_file_gen = current_fg.unwrap_or(0).saturating_add(1);

    tx.execute(
        "DELETE FROM symbols WHERE path_key = ?1",
        params![file.path_key],
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed clearing old symbols"))?;
    tx.execute(
        "INSERT INTO files (path_key, display_path, handle_identity, size, mtime_ns, index_oid, blob_id, parser_version, state, file_gen, indexed_at, payload_bytes)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
         ON CONFLICT(path_key) DO UPDATE SET
            display_path = excluded.display_path,
            handle_identity = excluded.handle_identity,
            size = excluded.size,
            mtime_ns = excluded.mtime_ns,
            index_oid = excluded.index_oid,
            blob_id = excluded.blob_id,
            parser_version = excluded.parser_version,
            state = excluded.state,
            file_gen = excluded.file_gen,
            indexed_at = excluded.indexed_at,
            payload_bytes = excluded.payload_bytes",
        params![
            file.path_key,
            file.display_path,
            file.handle_identity,
            file.size,
            file.mtime_ns,
            file.index_oid,
            file.blob_id,
            file.parser_version,
            file.state,
            next_file_gen,
            file.indexed_at,
            file.payload_bytes,
        ],
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed upserting cached file"))?;

    let mut ins = tx
        .prepare_cached(
            "INSERT INTO symbols (path_key, blob_id, parser_version, kind, is_call, name, enclosing_symbol, signature, first_line, last_line, ordinal)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        )
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed preparing symbol insert"))?;
    for sym in symbols {
        ins.execute(params![
            file.path_key,
            file.blob_id,
            file.parser_version,
            sym.kind,
            i32::from(sym.is_call),
            sym.name,
            sym.enclosing_symbol,
            sym.signature,
            sym.first_line,
            sym.last_line,
            sym.ordinal,
        ])
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed inserting symbol row"))?;
    }
    tx.execute(
        "UPDATE cache_meta SET generation = ?1 WHERE singleton = 1",
        params![next_root_gen],
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed advancing cache generation"))?;
    Ok(next_root_gen)
}

fn evict_lru_if_needed(
    tx: &rusqlite::Transaction<'_>,
    exclude_path: &str,
    incoming_bytes: i64,
) -> Result<(), DomainError> {
    let existing_total: i64 = tx
        .query_row(
            "SELECT COALESCE(SUM(payload_bytes), 0) FROM files WHERE path_key != ?1",
            params![exclude_path],
            |r| r.get(0),
        )
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed summing cache payload"))?;
    let mut total = existing_total.saturating_add(incoming_bytes);
    if total <= MAX_CACHE_PAYLOAD_BYTES {
        return Ok(());
    }
    let mut victims: Vec<(String, i64)> = Vec::new();
    {
        let mut stmt = tx
            .prepare(
                "SELECT path_key, payload_bytes FROM files WHERE path_key != ?1 ORDER BY indexed_at ASC, path_key ASC",
            )
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed preparing LRU scan"))?;
        let rows = stmt
            .query_map(params![exclude_path], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
            })
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed running LRU scan"))?;
        for row in rows {
            let (pk, bytes) =
                row.map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed reading LRU row"))?;
            victims.push((pk, bytes));
            total -= bytes;
            if total <= MAX_CACHE_PAYLOAD_BYTES {
                break;
            }
        }
    }
    for (pk, _) in victims {
        tx.execute("DELETE FROM files WHERE path_key = ?1", params![pk])
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed evicting LRU file"))?;
    }
    Ok(())
}

fn decode_symbol_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<CachedSymbolRow> {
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

/// Builds a safe escaped literal FTS5 query matching all terms (`"term1" "term2"`).
#[must_use]
pub fn build_escaped_fts_query(raw: &str) -> Option<String> {
    let mut terms: Vec<String> = Vec::new();
    let mut cur = String::new();
    for ch in raw.chars() {
        if ch.is_alphanumeric() || ch == '_' {
            cur.push(ch);
        } else if !cur.is_empty() {
            terms.push(format!("\"{}\"", cur.replace('"', "\"\"")));
            cur.clear();
        }
    }
    if !cur.is_empty() {
        terms.push(format!("\"{}\"", cur.replace('"', "\"\"")));
    }
    if terms.is_empty() {
        None
    } else {
        Some(terms.join(" "))
    }
}

/// Returns true when a rusqlite error is SQLite `BUSY` or `LOCKED`.
#[must_use]
pub fn is_sqlite_busy(err: &rusqlite::Error) -> bool {
    matches!(
        err.sqlite_error_code(),
        Some(rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked)
    )
}
