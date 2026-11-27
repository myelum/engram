//! Worktree `cache.db` publishing (monotonic non-reused `file_gen`, LRU eviction) and
//! single-transaction snapshot symbol search with keyset pagination.

use std::collections::BTreeSet;
use std::path::Path;

use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};

use crate::contract::{DomainError, ErrorCode};
use crate::store::cache::{
    CacheMeta, CachedFileRow, CachedSymbolRow, MAX_CACHE_DISK_BYTES, MAX_CACHE_PAYLOAD_BYTES,
    SearchCandidate, WorktreeCache, decode_symbol_row, is_sqlite_busy, read_meta_conn,
};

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
use crate::store::file_size_or_zero;

/// Compact bounded cursor key referencing a symbol row within a validated `(incarnation, generation)`
/// snapshot without embedding arbitrary-length paths (<= 48 bytes guaranteed).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CompactRecallCursorKey {
    pub is_call: u8,
    pub not_exact: u8,
    pub bm25_ord: u64,
    pub first_line: u32,
    pub rowid: i64,
}

impl CompactRecallCursorKey {
    /// Parses a compact rank key (`is_call:not_exact:bm25_hex:first_line:rowid`).
    pub fn parse(raw: &str) -> Result<Self, DomainError> {
        let mut parts = raw.split(':');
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
        if parts.next().is_some() {
            return Err(DomainError::new(
                ErrorCode::StaleCursor,
                "invalid recall cursor",
            ));
        }
        Ok(Self {
            is_call,
            not_exact,
            bm25_ord,
            first_line,
            rowid,
        })
    }
}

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

    /// Encodes the bounded scalar rank key (<= 48 bytes; path resolved inside validated snapshot).
    #[must_use]
    pub fn encode(&self) -> String {
        format!(
            "{}:{}:{:016x}:{}:{}",
            self.is_call, self.not_exact, self.bm25_ord, self.first_line, self.rowid
        )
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

    /// Atomically reads `cache_meta`, validates expected `(incarnation, generation)` inside the
    /// SAME deferred read transaction, resolves any compact cursor key's `path_key` in that
    /// snapshot, and streams keyset-filtered candidates past any offset (`ARCHITECTURE.md:150, 161`).
    pub fn search_candidates_snapshot(
        &mut self,
        query: &str,
        include_calls: bool,
        max_candidates: usize,
        expected_cursor_gen: Option<(&str, u64)>,
        after_compact: Option<CompactRecallCursorKey>,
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

        let after_rank = match after_compact {
            Some(c) => Some(resolve_cursor_rank_key(&tx, c)?),
            None => None,
        };

        let mut results: Vec<SearchCandidate> = Vec::new();
        let mut exact_rowids = BTreeSet::new();
        let need = max_candidates.saturating_add(1);

        for sym in query_exact_symbols(&tx, query, include_calls, after_rank.as_ref(), need)? {
            exact_rowids.insert(sym.rowid);
            results.push(SearchCandidate {
                exact_match: true,
                bm25_score: f64::NEG_INFINITY,
                symbol: sym,
            });
        }
        if let Some(fts_query) = build_escaped_fts_query(query) {
            let fts_hits = query_fts_symbols(
                &tx,
                &fts_query,
                query,
                include_calls,
                after_rank.as_ref(),
                need,
            )?;
            append_fts_hits(&mut results, &mut exact_rowids, fts_hits);
        }

        results.sort_by(|a, b| {
            RecallRankKey::from_candidate(a).cmp(&RecallRankKey::from_candidate(b))
        });
        let more_candidates_exist = results.len() > max_candidates;
        results.truncate(max_candidates);

        Ok(RecallSearchSnapshot {
            meta,
            candidates: results,
            more_candidates_exist,
        })
    }
}

fn resolve_cursor_rank_key(
    conn: &Connection,
    c: CompactRecallCursorKey,
) -> Result<RecallRankKey, DomainError> {
    let path_key: Option<String> = conn
        .query_row(
            "SELECT path_key FROM symbols WHERE rowid = ?1",
            params![c.rowid],
            |r| r.get(0),
        )
        .optional()
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed resolving cursor rowid"))?;
    let Some(path_key) = path_key else {
        return Err(DomainError::new(
            ErrorCode::StaleCursor,
            "recall cursor anchor row no longer exists",
        ));
    };
    Ok(RecallRankKey {
        is_call: c.is_call,
        not_exact: c.not_exact,
        bm25_ord: c.bm25_ord,
        path_key,
        first_line: c.first_line,
        rowid: c.rowid,
    })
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
    after_rank: Option<&RecallRankKey>,
    need_per_tier: usize,
) -> Result<Vec<CachedSymbolRow>, DomainError> {
    let exact_sql = if include_calls {
        "SELECT rowid, path_key, blob_id, parser_version, kind, is_call, name, enclosing_symbol, signature, first_line, last_line, ordinal
         FROM symbols WHERE name = ?1
         ORDER BY is_call ASC, path_key ASC, first_line ASC, rowid ASC"
    } else {
        "SELECT rowid, path_key, blob_id, parser_version, kind, is_call, name, enclosing_symbol, signature, first_line, last_line, ordinal
         FROM symbols WHERE name = ?1 AND is_call = 0
         ORDER BY path_key ASC, first_line ASC, rowid ASC"
    };
    let mut stmt = conn
        .prepare(exact_sql)
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "exact search prepare failed"))?;
    let mut rows = stmt
        .query(params![query])
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "exact search query failed"))?;
    let mut out = Vec::new();
    let mut decl_taken = 0usize;
    let mut call_taken = 0usize;
    while let Some(row) = rows
        .next()
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "exact row decode failed"))?
    {
        let sym = decode_symbol_row(row)
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "exact row decode failed"))?;
        let cand = SearchCandidate {
            exact_match: true,
            bm25_score: f64::NEG_INFINITY,
            symbol: sym,
        };
        if after_rank.is_some_and(|a| RecallRankKey::from_candidate(&cand) <= *a) {
            continue;
        }
        let tier_count = if cand.symbol.is_call {
            &mut call_taken
        } else {
            &mut decl_taken
        };
        if *tier_count >= need_per_tier {
            if !include_calls || (decl_taken >= need_per_tier && call_taken >= need_per_tier) {
                break;
            }
            continue;
        }
        *tier_count += 1;
        out.push(cand.symbol);
    }
    Ok(out)
}

fn query_fts_symbols(
    conn: &Connection,
    fts_query: &str,
    exact_name: &str,
    include_calls: bool,
    after_rank: Option<&RecallRankKey>,
    need_per_tier: usize,
) -> Result<Vec<(CachedSymbolRow, f64)>, DomainError> {
    let fts_sql = if include_calls {
        "SELECT s.rowid, s.path_key, s.blob_id, s.parser_version, s.kind, s.is_call, s.name, s.enclosing_symbol, s.signature, s.first_line, s.last_line, s.ordinal,
                bm25(symbol_fts, 4.0, 1.0) AS score
         FROM symbol_fts JOIN symbols s ON s.rowid = symbol_fts.rowid
         WHERE symbol_fts MATCH ?1 AND s.name != ?2
         ORDER BY s.is_call ASC, score ASC, s.path_key ASC, s.first_line ASC, s.rowid ASC"
    } else {
        "SELECT s.rowid, s.path_key, s.blob_id, s.parser_version, s.kind, s.is_call, s.name, s.enclosing_symbol, s.signature, s.first_line, s.last_line, s.ordinal,
                bm25(symbol_fts, 4.0, 1.0) AS score
         FROM symbol_fts JOIN symbols s ON s.rowid = symbol_fts.rowid
         WHERE symbol_fts MATCH ?1 AND s.is_call = 0 AND s.name != ?2
         ORDER BY score ASC, s.path_key ASC, s.first_line ASC, s.rowid ASC"
    };
    let mut stmt = conn
        .prepare(fts_sql)
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "symbol FTS prepare failed"))?;
    let mut rows = stmt
        .query(params![fts_query, exact_name])
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "symbol FTS query failed"))?;
    let mut out = Vec::new();
    let mut decl_taken = 0usize;
    let mut call_taken = 0usize;
    while let Some(row) = rows
        .next()
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "FTS row decode failed"))?
    {
        let sym = decode_symbol_row(row)
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "FTS row decode failed"))?;
        let score: f64 = row
            .get(12)
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "FTS score decode failed"))?;
        let cand = SearchCandidate {
            exact_match: false,
            bm25_score: score,
            symbol: sym,
        };
        if after_rank.is_some_and(|a| RecallRankKey::from_candidate(&cand) <= *a) {
            continue;
        }
        let tier_count = if cand.symbol.is_call {
            &mut call_taken
        } else {
            &mut decl_taken
        };
        if *tier_count >= need_per_tier {
            if !include_calls || (decl_taken >= need_per_tier && call_taken >= need_per_tier) {
                break;
            }
            continue;
        }
        *tier_count += 1;
        out.push((cand.symbol, score));
    }
    Ok(out)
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
