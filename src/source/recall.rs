//! Verified `recall` execution: global indexed search with single-transaction generation/ranking
//! snapshot, keyset pagination over examined candidates, and path-scoped verified symbol filtering.

use std::collections::{BTreeMap, BTreeSet};
use std::time::Instant;

use crate::contract::{
    Coverage, CursorPayload, DomainError, EffectiveBudget, ErrorCode, RecallArgs, RecallData,
    SkippedCounts, SymbolHit, validate_limit,
};
use crate::source::cursors::{
    ParsedRecallCursor, empty_partial_recall, empty_verified_recall, live_blob_for_path,
    parse_recall_cursor, validate_blob_cursor, verify_live_blob,
};
use crate::source::discovery::{
    RefreshOutcome, RefreshTarget, refresh_single_file, run_bounded_discovery,
};
use crate::source::git::hash_working_blob;
use crate::source::parser::PARSER_VERSION;
use crate::source::paths::{FileSkipReason, language_for_path};
use crate::source::{
    L2_SERVICE_DEADLINE, MAX_FILE_VALIDATIONS_PER_PAGE, MAX_RECALL_CANDIDATES, SourceEngine,
};
use crate::store::cache::{CacheOpenResult, CachedSymbolRow, SearchCandidate, WorktreeCache};
use crate::store::cache_ops::RecallRankKey;
use crate::store::ledger_read::{digest_filter, pack_paged_list};

/// Verified global recall outcome pairing emitted items, last examined key, whether more remain, and snapshot tag.
struct VerifiedRecallOutcome {
    pairs: Vec<(String, SymbolHit)>,
    last_examined_key: Option<String>,
    has_unexamined: bool,
    incarnation: String,
    generation: u64,
}

impl SourceEngine {
    /// Executes `recall`: verified symbol search across the indexed corpus or one path.
    pub fn recall(
        &self,
        args: &RecallArgs,
        allow_cache_refresh: bool,
        now_secs: i64,
        budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        let start = Instant::now();
        let limit = validate_limit(args.limit)?;
        let mut skipped = SkippedCounts::default();

        if let Some(rel_path) = &args.path {
            return self.recall_single_path(
                args,
                rel_path,
                allow_cache_refresh,
                now_secs,
                limit,
                start,
                budget,
            );
        }

        let filter_hash = digest_filter(&[
            &self.root_id,
            &PARSER_VERSION.to_string(),
            &args.query,
            if args.include_calls { "1" } else { "0" },
        ]);
        // Parse continuation cursor FIRST before opening any rebuild-capable cache (`ARCHITECTURE.md:161`).
        let parsed_cursor = parse_recall_cursor(args.cursor.as_deref(), &filter_hash)?;
        let is_continuation = parsed_cursor.is_some();
        let mut cache = match self.open_recall_cache(is_continuation, allow_cache_refresh)? {
            CacheOpenResult::Ready(c) => c,
            CacheOpenResult::Busy => {
                skipped.busy += 1;
                return empty_partial_recall(skipped, budget);
            }
            CacheOpenResult::NeedsRebuild => {
                skipped.needs_index += 1;
                return empty_partial_recall(skipped, budget);
            }
            // An empty success would read as "no such symbol".
            CacheOpenResult::Unreadable(err) => return Err(err),
        };

        let mut discovery_exhausted = false;
        if !is_continuation && allow_cache_refresh {
            match run_bounded_discovery(&self.root, &self.git, &mut cache, now_secs, &mut skipped) {
                Ok(disc) => discovery_exhausted = disc.exhausted,
                Err(e) if e.code == ErrorCode::Corrupt => {
                    drop(cache);
                    self.try_rebuild_corrupt_cache(true);
                    skipped.needs_index += 1;
                    return empty_partial_recall(skipped, budget);
                }
                Err(e) => return Err(e),
            }
        }

        let outcome = match self.verify_recall_candidates(
            &mut cache,
            args,
            parsed_cursor.as_ref(),
            allow_cache_refresh,
            now_secs,
            start,
            &mut skipped,
        ) {
            Ok(v) => v,
            Err(e) if e.code == ErrorCode::Corrupt => {
                drop(cache);
                self.try_rebuild_corrupt_cache(allow_cache_refresh && !is_continuation);
                if is_continuation {
                    return Err(DomainError::new(
                        ErrorCode::StaleCursor,
                        "recall cursor invalidated by cache corruption",
                    ));
                }
                skipped.needs_index += 1;
                return empty_partial_recall(skipped, budget);
            }
            Err(e) => return Err(e),
        };

        pack_global_recall_page(
            outcome,
            filter_hash,
            discovery_exhausted,
            skipped,
            limit,
            budget,
        )
    }

    fn open_recall_cache(
        &self,
        is_continuation: bool,
        allow_cache_refresh: bool,
    ) -> Result<CacheOpenResult, DomainError> {
        if !is_continuation {
            return self.open_cache_for_recall(allow_cache_refresh);
        }
        match WorktreeCache::open_existing(
            &self.cache_db_path,
            &self.project_id,
            &self.root_id,
            true,
        )? {
            CacheOpenResult::NeedsRebuild => Err(DomainError::new(
                ErrorCode::StaleCursor,
                "recall cursor stale; worktree cache missing or rebuilt",
            )),
            other => Ok(other),
        }
    }

    fn try_rebuild_corrupt_cache(&self, allowed: bool) {
        if allowed {
            let _ = WorktreeCache::rebuild_if_corrupt_quiesced(
                &self.cache_db_path,
                &self.project_id,
                &self.root_id,
            );
        }
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "path-directed recall shares validated context and service deadline"
    )]
    fn recall_single_path(
        &self,
        args: &RecallArgs,
        rel_path: &str,
        allow_cache_refresh: bool,
        now_secs: i64,
        limit: usize,
        start: Instant,
        budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        let mut skipped = SkippedCounts::default();
        let Some(lang) = language_for_path(rel_path) else {
            return empty_verified_recall(skipped, budget);
        };
        let can_publish = allow_cache_refresh && args.cursor.is_none();
        let (read, pre_io_gen) = match self.read_resolved_live_with_gen(rel_path, can_publish) {
            Ok(pair) => pair,
            Err(FileSkipReason::Missing) => {
                let existing_gen = self.peek_file_gen(rel_path, can_publish);
                self.remove_missing_path_if_writable(rel_path, can_publish, existing_gen);
                return empty_verified_recall(skipped, budget);
            }
            Err(reason) => {
                reason.record(&mut skipped);
                return empty_partial_recall(skipped, budget);
            }
        };

        let live_blob = hash_working_blob(self.git.blob_alg, &read.bytes);
        let filter_hash = digest_filter(&[
            &self.root_id,
            &PARSER_VERSION.to_string(),
            &args.query,
            &read.path_key,
            if args.include_calls { "1" } else { "0" },
        ]);
        // Validate continuation cursor BEFORE touching or refreshing cache (`ARCHITECTURE.md:161`).
        let after_idx =
            validate_blob_cursor(args.cursor.as_deref(), "recall", &filter_hash, &live_blob)?;

        let deadline = start + L2_SERVICE_DEADLINE;
        if Instant::now() >= deadline {
            skipped.discovery_limit += 1;
            return empty_partial_recall(skipped, budget);
        }

        let syms = self.resolve_verified_file_symbols(
            &read,
            &live_blob,
            lang,
            args.include_calls,
            can_publish,
            pre_io_gen,
            now_secs,
            Some(deadline),
            &mut skipped,
        )?;
        // Revalidate live path binding/blob and interactive deadline before emitting spans (`ARCHITECTURE.md:159, 165`).
        if Instant::now() >= deadline {
            skipped.busy += 1;
            return empty_partial_recall(skipped, budget);
        }
        if !self.revalidate_live_blob(&read.path_key, &live_blob) {
            skipped.busy += 1;
            return empty_partial_recall(skipped, budget);
        }

        let pairs = filter_path_symbols(&args.query, syms, after_idx);
        let coverage = if skipped.any() {
            Coverage::Partial
        } else {
            Coverage::Verified
        };
        pack_blob_paged_recall(
            "recall",
            pairs,
            filter_hash,
            live_blob,
            coverage,
            skipped,
            limit,
            budget,
        )
    }

    fn remove_missing_path_if_writable(
        &self,
        rel_path: &str,
        allow_cache_refresh: bool,
        expected_gen: Option<u64>,
    ) {
        let Some(fg) = expected_gen else {
            return;
        };
        if !allow_cache_refresh {
            return;
        }
        if let Ok(CacheOpenResult::Ready(mut c)) = WorktreeCache::open_existing(
            &self.cache_db_path,
            &self.project_id,
            &self.root_id,
            false,
        ) {
            let _ = c.remove_file_fenced(rel_path, fg);
        }
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "candidate verification coordinates single-tx search, refresh, deadline, and skips"
    )]
    fn verify_recall_candidates(
        &self,
        cache: &mut WorktreeCache,
        args: &RecallArgs,
        parsed_cursor: Option<&ParsedRecallCursor>,
        allow_cache_refresh: bool,
        now_secs: i64,
        start: Instant,
        skipped: &mut SkippedCounts,
    ) -> Result<VerifiedRecallOutcome, DomainError> {
        let expected_gen = parsed_cursor.map(|c| (c.incarnation.as_str(), c.generation));
        let after_rank = parsed_cursor.map(|c| c.after_rank);
        let mut snap = cache.search_candidates_snapshot(
            &args.query,
            args.include_calls,
            MAX_RECALL_CANDIDATES,
            expected_gen,
            after_rank,
        )?;

        if parsed_cursor.is_none() && allow_cache_refresh {
            let refreshed =
                self.refresh_stale_candidates(cache, &snap.candidates, now_secs, start, skipped)?;
            if refreshed {
                snap = cache.search_candidates_snapshot(
                    &args.query,
                    args.include_calls,
                    MAX_RECALL_CANDIDATES,
                    None,
                    None,
                )?;
            }
        }

        let verify_start = Instant::now();
        let (pairs, last_examined_key, stopped_early) =
            self.emit_verified_candidates(snap.candidates, verify_start, skipped);
        Ok(VerifiedRecallOutcome {
            pairs,
            last_examined_key,
            has_unexamined: snap.more_candidates_exist || stopped_early,
            incarnation: snap.meta.incarnation,
            generation: snap.meta.generation,
        })
    }

    fn refresh_stale_candidates(
        &self,
        cache: &mut WorktreeCache,
        candidates: &[SearchCandidate],
        now_secs: i64,
        start: Instant,
        skipped: &mut SkippedCounts,
    ) -> Result<bool, DomainError> {
        let mut checked_paths: BTreeSet<String> = BTreeSet::new();
        let mut stale_paths = Vec::new();
        for cand in candidates {
            if checked_paths.len() >= MAX_FILE_VALIDATIONS_PER_PAGE
                || start.elapsed() >= L2_SERVICE_DEADLINE
            {
                break;
            }
            if !checked_paths.insert(cand.symbol.path_key.clone()) {
                continue;
            }
            let live_blob = live_blob_for_path(&self.root, &self.git, &cand.symbol.path_key);
            let is_fresh = live_blob.as_deref() == Some(cand.symbol.blob_id.as_str())
                && cand.symbol.parser_version == PARSER_VERSION;
            if !is_fresh {
                stale_paths.push(cand.symbol.path_key.clone());
            }
        }

        let mut refreshed_any = false;
        for sp in stale_paths {
            if start.elapsed() >= L2_SERVICE_DEADLINE {
                skipped.discovery_limit += 1;
                break;
            }
            let outcome = refresh_single_file(
                &self.root,
                &self.git,
                cache,
                RefreshTarget {
                    rel_path: &sp,
                    index_oid: None,
                    now_secs,
                },
                skipped,
            )?;
            if matches!(
                outcome,
                RefreshOutcome::Published(_) | RefreshOutcome::Removed
            ) {
                refreshed_any = true;
            }
        }
        Ok(refreshed_any)
    }

    fn emit_verified_candidates(
        &self,
        candidates: Vec<SearchCandidate>,
        verify_start: Instant,
        skipped: &mut SkippedCounts,
    ) -> (Vec<(String, SymbolHit)>, Option<String>, bool) {
        let mut verified_blobs: BTreeMap<String, Result<String, FileSkipReason>> = BTreeMap::new();
        let mut pairs = Vec::new();
        let mut last_examined_key: Option<String> = None;
        let mut stopped_early = false;
        for cand in candidates {
            let path = &cand.symbol.path_key;
            let unverified = !verified_blobs.contains_key(path);
            let over_cap = verified_blobs.len() >= MAX_FILE_VALIDATIONS_PER_PAGE
                || (!verified_blobs.is_empty() && verify_start.elapsed() >= L2_SERVICE_DEADLINE);
            if unverified && over_cap {
                skipped.discovery_limit += 1;
                stopped_early = true;
                break;
            }
            if unverified {
                let check = verify_live_blob(&self.root, &self.git, path);
                verified_blobs.insert(path.clone(), check);
            }
            let rank_key = RecallRankKey::from_candidate(&cand).encode();
            last_examined_key = Some(rank_key.clone());
            match verified_blobs.get(path) {
                Some(Ok(live_blob))
                    if *live_blob == cand.symbol.blob_id
                        && cand.symbol.parser_version == PARSER_VERSION =>
                {
                    pairs.push((
                        rank_key,
                        SymbolHit {
                            path: cand.symbol.path_key,
                            blob: cand.symbol.blob_id,
                            kind: cand.symbol.kind,
                            name: cand.symbol.name,
                            signature: cand.symbol.signature,
                            first_line: cand.symbol.first_line,
                            last_line: cand.symbol.last_line,
                            enclosing_symbol: cand.symbol.enclosing_symbol,
                        },
                    ));
                }
                Some(Ok(_)) => skipped.needs_index += 1,
                Some(Err(reason)) => reason.record(skipped),
                None => {}
            }
        }
        (pairs, last_examined_key, stopped_early)
    }
}

fn pack_global_recall_page(
    outcome: VerifiedRecallOutcome,
    filter_hash: String,
    discovery_exhausted: bool,
    skipped: SkippedCounts,
    limit: usize,
    budget: EffectiveBudget,
) -> Result<String, DomainError> {
    let coverage = if discovery_exhausted || outcome.has_unexamined || skipped.any() {
        Coverage::Partial
    } else {
        Coverage::Indexed
    };
    let trailing = if outcome.has_unexamined {
        outcome.last_examined_key
    } else {
        None
    };
    let inc = outcome.incarnation;
    let gen_val = outcome.generation;
    crate::store::ledger_read::pack_paged_list_with_tail(
        outcome.pairs,
        limit,
        trailing,
        budget,
        |key| CursorPayload {
            v: 1,
            op: "recall".to_owned(),
            filter_hash: filter_hash.clone(),
            snapshot: None,
            as_of: None,
            incarnation: Some(inc.clone()),
            generation: Some(gen_val),
            epoch: None,
            key: key.to_owned(),
        },
        |items, next_cursor| RecallData {
            items,
            coverage,
            skipped: skipped.clone(),
            next_cursor,
        },
    )
}

fn filter_path_symbols(
    query: &str,
    syms: Vec<CachedSymbolRow>,
    after_idx: Option<usize>,
) -> Vec<(String, SymbolHit)> {
    let query_terms: Vec<String> = query
        .split(|c: char| !c.is_alphanumeric() && c != '_')
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase)
        .collect();
    let mut matched: Vec<(bool, bool, SymbolHit)> = syms
        .into_iter()
        .filter_map(|s| {
            let exact = s.name == query;
            let hay = format!(
                "{} {}",
                s.name.to_ascii_lowercase(),
                s.signature.to_ascii_lowercase()
            );
            let all_terms = !query_terms.is_empty() && query_terms.iter().all(|t| hay.contains(t));
            if !exact && !all_terms {
                return None;
            }
            Some((
                s.is_call,
                !exact,
                SymbolHit {
                    path: s.path_key,
                    blob: s.blob_id,
                    kind: s.kind,
                    name: s.name,
                    signature: s.signature,
                    first_line: s.first_line,
                    last_line: s.last_line,
                    enclosing_symbol: s.enclosing_symbol,
                },
            ))
        })
        .collect();
    matched.sort_by(|a, b| {
        a.0.cmp(&b.0)
            .then_with(|| a.1.cmp(&b.1))
            .then_with(|| a.2.first_line.cmp(&b.2.first_line))
    });
    matched
        .into_iter()
        .enumerate()
        .filter(|(idx, _)| after_idx.is_none_or(|a| *idx > a))
        .map(|(idx, (_, _, hit))| (idx.to_string(), hit))
        .collect()
}

/// Converts source-ordered symbol rows into keyset-paginated `(ordinal, SymbolHit)` pairs,
/// preserving each row's verified `blob_id` directly.
pub(super) fn symbols_to_pairs(
    syms: Vec<CachedSymbolRow>,
    after_idx: Option<usize>,
) -> Vec<(String, SymbolHit)> {
    syms.into_iter()
        .enumerate()
        .filter(|(idx, _)| after_idx.is_none_or(|a| *idx > a))
        .map(|(idx, s)| {
            (
                idx.to_string(),
                SymbolHit {
                    path: s.path_key,
                    blob: s.blob_id,
                    kind: s.kind,
                    name: s.name,
                    signature: s.signature,
                    first_line: s.first_line,
                    last_line: s.last_line,
                    enclosing_symbol: s.enclosing_symbol,
                },
            )
        })
        .collect()
}

/// Packs path-scoped `recall`/`outline` hits with a blob-bound continuation cursor.
#[expect(
    clippy::too_many_arguments,
    reason = "packs path-scoped recall/outline response with blob-bound cursor"
)]
pub(super) fn pack_blob_paged_recall(
    op_name: &'static str,
    pairs: Vec<(String, SymbolHit)>,
    filter_hash: String,
    live_blob: String,
    coverage: Coverage,
    skipped: SkippedCounts,
    limit: usize,
    budget: EffectiveBudget,
) -> Result<String, DomainError> {
    pack_paged_list(
        pairs,
        limit,
        budget,
        |key| CursorPayload {
            v: 1,
            op: op_name.to_owned(),
            filter_hash: filter_hash.clone(),
            snapshot: Some(live_blob.clone()),
            as_of: None,
            incarnation: None,
            generation: None,
            epoch: None,
            key: key.to_owned(),
        },
        |items, next_cursor| RecallData {
            items,
            coverage,
            skipped: skipped.clone(),
            next_cursor,
        },
    )
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "unit test setup")]
mod tests {
    use std::fs;
    use std::time::{Duration, Instant};

    use tempfile::TempDir;

    use super::*;
    use crate::store::path_fs_identity;

    #[test]
    fn emit_verified_candidates_verifies_first_file_even_if_deadline_elapsed() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path().join("repo");
        fs::create_dir_all(root.join("src")).unwrap();
        let file_path = root.join("src/lib.rs");
        fs::write(&file_path, "pub fn demo() {}\n").unwrap();
        let canon = fs::canonicalize(&root).unwrap();
        let fs_id = path_fs_identity(&canon).unwrap();
        let engine = SourceEngine::new(
            canon,
            tmp.path().join("cache.db"),
            "p1".to_owned(),
            "r1".to_owned(),
            fs_id,
        )
        .unwrap();
        let live_blob = verify_live_blob(&engine.root, &engine.git, "src/lib.rs").unwrap();
        let cand = SearchCandidate {
            exact_match: true,
            bm25_score: f64::NEG_INFINITY,
            symbol: CachedSymbolRow {
                rowid: 1,
                path_key: "src/lib.rs".to_owned(),
                blob_id: live_blob,
                parser_version: PARSER_VERSION,
                kind: "fn".to_owned(),
                is_call: false,
                name: "demo".to_owned(),
                enclosing_symbol: None,
                signature: "pub fn demo()".to_owned(),
                first_line: 1,
                last_line: 1,
                ordinal: 0,
            },
        };
        let expired = Instant::now()
            .checked_sub(Duration::from_secs(5))
            .unwrap_or_else(Instant::now);
        let mut skipped = SkippedCounts::default();
        let (pairs, _, _) = engine.emit_verified_candidates(vec![cand], expired, &mut skipped);
        assert_eq!(pairs.len(), 1, "first verified file must not be starved");
        assert_eq!(pairs[0].1.name, "demo");
    }
}
