//! Worktree `cache.db` publishing (generation-fenced upserts, LRU eviction) and exact/FTS5
//! symbol search queries.

use std::collections::BTreeSet;
use std::path::Path;

use rusqlite::{OptionalExtension, TransactionBehavior, params};

use crate::contract::{DomainError, ErrorCode};
use crate::store::cache::{
    CachedFileRow, CachedSymbolRow, MAX_CACHE_DISK_BYTES, MAX_CACHE_PAYLOAD_BYTES, SearchCandidate,
    WorktreeCache, build_escaped_fts_query, decode_symbol_row, is_sqlite_busy,
};
use crate::store::file_size_or_zero;

impl WorktreeCache {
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
        let mut seen_rowids = BTreeSet::new();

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
}

fn append_fts_candidates(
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
