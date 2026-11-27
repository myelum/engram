//! Worktree `cache.db` publishing (monotonic non-reused `file_gen`, LRU eviction) and
//! single-transaction snapshot symbol search with keyset pagination.

use std::collections::BTreeSet;
use std::path::Path;

use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};

use crate::contract::{DomainError, ErrorCode};
use crate::store::cache::{
    CacheMeta, CachedFileRow, CachedSymbolRow, MAX_CACHE_DISK_BYTES, MAX_CACHE_PAYLOAD_BYTES,
    SearchCandidate, WorktreeCache, build_escaped_fts_query, decode_symbol_row, is_sqlite_busy,
    read_meta_conn,
};
use crate::store::file_size_or_zero;

/// Canonical rank tuple used for deterministic keyset pagination of global `recall`.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct RecallRankKey {
    pub is_call: u8,
    pub not_exact: u8,
    pub bm25_ord: u64,
    pub path_key: String,
    pub first_line: u32,
    pub rowid: i64,
}

impl RecallRankKey {
    /// Builds the total-order rank tuple for one candidate.
    #[must_use]
    pub fn from_candidate(c: &SearchCandidate) -> Self {
        Self {
            is_call: u8::from(c.symbol.is_call),
            not_exact: u8::from(!c.exact_match),
            bm25_ord: f64_total_order_key(c.bm25_score),
            path_key: c.symbol.path_key.clone(),
            first_line: c.symbol.first_line,
            rowid: c.symbol.rowid,
        }
    }

    /// Encodes the rank key as a compact deterministic string for opaque cursor payloads.
    #[must_use]
    pub fn encode(&self) -> String {
        format!(
            "{}:{}:{:016x}:{}:{}:{}",
            self.is_call, self.not_exact, self.bm25_ord, self.first_line, self.rowid, self.path_key
        )
    }

    /// Parses an encoded rank key back into a `RecallRankKey`.
    pub fn parse(raw: &str) -> Result<Self, DomainError> {
        let mut parts = raw.splitn(6, ':');
        let is_call: u8 = parts
            .next()
            .and_then(|s| s.parse().ok())
            .ok_or_else(|| DomainError::new(ErrorCode::StaleCursor, "invalid recall cursor"))?;
        let not_exact: u8 = parts
            .next()
            .and_then(|s| s.parse().ok())
            .ok_or_else(|| DomainError::new(ErrorCode::StaleCursor, "invalid recall cursor"))?;
        let bm25_ord = parts
            .next()
            .and_then(|s| u64::from_str_radix(s, 16).ok())
            .ok_or_else(|| DomainError::new(ErrorCode::StaleCursor, "invalid recall cursor"))?;
        let first_line: u32 = parts
            .next()
            .and_then(|s| s.parse().ok())
            .ok_or_else(|| DomainError::new(ErrorCode::StaleCursor, "invalid recall cursor"))?;
        let rowid: i64 = parts
            .next()
            .and_then(|s| s.parse().ok())
            .ok_or_else(|| DomainError::new(ErrorCode::StaleCursor, "invalid recall cursor"))?;
        let path_key = parts
            .next()
            .ok_or_else(|| DomainError::new(ErrorCode::StaleCursor, "invalid recall cursor"))?
            .to_owned();
        Ok(Self {
            is_call,
            not_exact,
            bm25_ord,
            path_key,
            first_line,
            rowid,
        })
    }
}

/// Maps `f64` IEEE-754 bits to an order-preserving `u64` matching `f64::total_cmp`.
fn f64_total_order_key(v: f64) -> u64 {
    let bits = v.to_bits();
    let mask = if (bits >> 63) != 0 {
        u64::MAX
    } else {
        1u64 << 63
    };
    bits ^ mask
}

/// Single-transaction search snapshot pairing `(CacheMeta, candidates, has_more_in_index)`.
pub struct RecallSearchSnapshot {
    pub meta: CacheMeta,
    pub candidates: Vec<SearchCandidate>,
    pub more_candidates_exist: bool,
}

impl WorktreeCache {
    /// Publishes one parsed file atomically against `expected_file_gen` (observed BEFORE source I/O).
    /// Assigns a monotonic never-reused `file_gen` from `cache_meta.next_file_gen`.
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
        let next_root_gen = upsert_file_and_symbols_tx(&tx, file, symbols)?;

        match tx.commit() {
            Ok(()) => Ok(Some(u64::try_from(next_root_gen).unwrap_or(1))),
            Err(err) if is_sqlite_busy(&err) => Ok(None),
            Err(_) => Err(DomainError::new(
                ErrorCode::IoError,
                "failed committing cache publish",
            )),
        }
    }

    /// Atomically reads `cache_meta`, optionally validates expected `(incarnation, generation)`
    /// inside the SAME deferred read transaction, and returns the next bounded page of keyset-sorted
    /// candidates strictly after `after_rank` (`ARCHITECTURE.md:150, 161`).
    pub fn search_candidates_snapshot(
        &mut self,
        query: &str,
        include_calls: bool,
        max_candidates: usize,
        expected_cursor_gen: Option<(&str, u64)>,
        after_rank: Option<&RecallRankKey>,
    ) -> Result<RecallSearchSnapshot, DomainError> {
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Deferred)
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed starting search read tx"))?;
        let meta = read_meta_conn(&tx)?;
        if let Some((exp_inc, exp_gen)) = expected_cursor_gen
            && (meta.incarnation != exp_inc || meta.generation != exp_gen)
        {
            return Err(DomainError::new(
                ErrorCode::StaleCursor,
                "recall cursor stale; cache generation changed",
            ));
        }

        // Fetch bounded pool larger than max_candidates so keyset continuation past rank 64 works.
        let pool_cap = max_candidates.saturating_mul(16).max(512);
        let mut results: Vec<SearchCandidate> = Vec::new();
        let mut seen_rowids = BTreeSet::new();

        for sym in query_exact_symbols(&tx, query, include_calls, pool_cap)? {
            if seen_rowids.insert(sym.rowid) {
                results.push(SearchCandidate {
                    exact_match: true,
                    bm25_score: f64::NEG_INFINITY,
                    symbol: sym,
                });
            }
        }
        if let Some(fts_query) = build_escaped_fts_query(query) {
            let fts_hits = query_fts_symbols(&tx, &fts_query, include_calls, pool_cap)?;
            append_fts_hits(&mut results, &mut seen_rowids, fts_hits);
        }

        results.sort_by(|a, b| {
            RecallRankKey::from_candidate(a).cmp(&RecallRankKey::from_candidate(b))
        });
        if let Some(after) = after_rank {
            results.retain(|c| RecallRankKey::from_candidate(c) > *after);
        }
        let more_candidates_exist = results.len() > max_candidates;
        results.truncate(max_candidates);

        Ok(RecallSearchSnapshot {
            meta,
            candidates: results,
            more_candidates_exist,
        })
    }
}

fn append_fts_hits(
    results: &mut Vec<SearchCandidate>,
    seen_rowids: &mut BTreeSet<i64>,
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

fn query_exact_symbols(
    conn: &Connection,
    query: &str,
    include_calls: bool,
    limit: usize,
) -> Result<Vec<CachedSymbolRow>, DomainError> {
    let exact_sql = if include_calls {
        "SELECT rowid, path_key, blob_id, parser_version, kind, is_call, name, enclosing_symbol, signature, first_line, last_line, ordinal
         FROM symbols WHERE name = ?1
         ORDER BY is_call ASC, path_key ASC, first_line ASC, rowid ASC LIMIT ?2"
    } else {
        "SELECT rowid, path_key, blob_id, parser_version, kind, is_call, name, enclosing_symbol, signature, first_line, last_line, ordinal
         FROM symbols WHERE name = ?1 AND is_call = 0
         ORDER BY path_key ASC, first_line ASC, rowid ASC LIMIT ?2"
    };
    let lim = i64::try_from(limit).unwrap_or(512);
    let mut stmt = conn
        .prepare(exact_sql)
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "exact search prepare failed"))?;
    let mapped = stmt
        .query_map(params![query, lim], decode_symbol_row)
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "exact search query failed"))?;
    mapped
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "exact row decode failed"))
}

fn query_fts_symbols(
    conn: &Connection,
    fts_query: &str,
    include_calls: bool,
    limit: usize,
) -> Result<Vec<(CachedSymbolRow, f64)>, DomainError> {
    let fts_sql = if include_calls {
        "SELECT s.rowid, s.path_key, s.blob_id, s.parser_version, s.kind, s.is_call, s.name, s.enclosing_symbol, s.signature, s.first_line, s.last_line, s.ordinal,
                bm25(symbol_fts, 4.0, 1.0) AS score
         FROM symbol_fts JOIN symbols s ON s.rowid = symbol_fts.rowid
         WHERE symbol_fts MATCH ?1
         ORDER BY s.is_call ASC, score ASC, s.path_key ASC, s.first_line ASC, s.rowid ASC LIMIT ?2"
    } else {
        "SELECT s.rowid, s.path_key, s.blob_id, s.parser_version, s.kind, s.is_call, s.name, s.enclosing_symbol, s.signature, s.first_line, s.last_line, s.ordinal,
                bm25(symbol_fts, 4.0, 1.0) AS score
         FROM symbol_fts JOIN symbols s ON s.rowid = symbol_fts.rowid
         WHERE symbol_fts MATCH ?1 AND s.is_call = 0
         ORDER BY score ASC, s.path_key ASC, s.first_line ASC, s.rowid ASC LIMIT ?2"
    };
    let lim = i64::try_from(limit).unwrap_or(512);
    let mut stmt = conn
        .prepare(fts_sql)
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "symbol FTS prepare failed"))?;
    let decode_scored = |r: &rusqlite::Row<'_>| -> rusqlite::Result<(CachedSymbolRow, f64)> {
        Ok((decode_symbol_row(r)?, r.get::<_, f64>(12)?))
    };
    let mapped = stmt
        .query_map(params![fts_query, lim], decode_scored)
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "symbol FTS query failed"))?;
    mapped
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "FTS row decode failed"))
}

fn upsert_file_and_symbols_tx(
    tx: &rusqlite::Transaction<'_>,
    file: &CachedFileRow,
    symbols: &[CachedSymbolRow],
) -> Result<i64, DomainError> {
    let (cur_root_gen, cur_next_fg): (i64, i64) = tx
        .query_row(
            "SELECT generation, next_file_gen FROM cache_meta WHERE singleton = 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "missing cache_meta"))?;
    let next_root_gen = cur_root_gen.saturating_add(1);
    let assigned_fg = cur_next_fg.max(1);
    let updated_next_fg = assigned_fg.saturating_add(1);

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
            assigned_fg,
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
        "UPDATE cache_meta SET generation = ?1, next_file_gen = ?2 WHERE singleton = 1",
        params![next_root_gen, updated_next_fg],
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
