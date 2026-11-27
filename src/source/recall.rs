//! Verified `recall` execution: global indexed search with bounded discovery and live
//! verification, plus path-scoped verified symbol filtering and blob-bound paging.

use std::collections::{BTreeMap, BTreeSet};
use std::time::Instant;

use crate::contract::{
    Coverage, CursorPayload, DomainError, EffectiveBudget, RecallArgs, RecallData, SkippedCounts,
    SymbolHit, validate_limit,
};
use crate::source::cursors::{
    empty_partial_recall, empty_verified_recall, live_blob_for_path, read_live_with_retry,
    validate_blob_cursor, validate_recall_cursor, verify_live_blob,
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
use crate::store::ledger_read::{digest_filter, pack_paged_list};

/// Verified recall page items paired with the cache `(incarnation, generation)` tag.
type VerifiedRecallPage = (Vec<(String, SymbolHit)>, (String, u64));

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
                budget,
            );
        }

        let Some(mut cache) = self.open_cache_for_recall(allow_cache_refresh)? else {
            skipped.needs_index += 1;
            return empty_partial_recall(skipped, budget);
        };

        let filter_hash = digest_filter(&[&args.query, if args.include_calls { "1" } else { "0" }]);
        let is_continuation = args.cursor.is_some();
        let after_idx = validate_recall_cursor(args.cursor.as_deref(), &cache, &filter_hash)?;

        let mut discovery_exhausted = false;
        if !is_continuation && allow_cache_refresh {
            let disc = run_bounded_discovery(
                &self.root_path,
                &self.git,
                &mut cache,
                now_secs,
                &mut skipped,
            )?;
            discovery_exhausted = disc.exhausted;
        }

        let (verified_pairs, gen_meta) = self.verify_recall_candidates(
            &mut cache,
            args,
            after_idx,
            is_continuation,
            allow_cache_refresh,
            now_secs,
            start,
            &mut skipped,
        )?;

        let coverage = if discovery_exhausted || skipped.any() {
            Coverage::Partial
        } else {
            Coverage::Indexed
        };
        pack_paged_list(
            verified_pairs,
            limit,
            budget,
            |key| CursorPayload {
                v: 1,
                op: "recall".to_owned(),
                filter_hash: filter_hash.clone(),
                snapshot: None,
                as_of: None,
                incarnation: Some(gen_meta.0.clone()),
                generation: Some(gen_meta.1),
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

    #[expect(
        clippy::too_many_arguments,
        reason = "path-directed recall shares validated context from recall dispatcher"
    )]
    fn recall_single_path(
        &self,
        args: &RecallArgs,
        rel_path: &str,
        allow_cache_refresh: bool,
        now_secs: i64,
        limit: usize,
        budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        let mut skipped = SkippedCounts::default();
        let Some(lang) = language_for_path(rel_path) else {
            return empty_verified_recall(skipped, budget);
        };
        let read = match read_live_with_retry(&self.root_path, rel_path) {
            Ok(r) => r,
            Err(FileSkipReason::Missing) => {
                self.remove_missing_path_if_writable(rel_path, allow_cache_refresh);
                return empty_verified_recall(skipped, budget);
            }
            Err(reason) => {
                reason.record(&mut skipped);
                return empty_partial_recall(skipped, budget);
            }
        };

        let live_blob = hash_working_blob(self.git.blob_alg, &read.bytes);
        let syms = self.resolve_verified_file_symbols(
            &read,
            &live_blob,
            lang,
            args.include_calls,
            allow_cache_refresh,
            now_secs,
            &mut skipped,
        )?;
        let filter_hash = digest_filter(&[
            &args.query,
            &read.path_key,
            if args.include_calls { "1" } else { "0" },
        ]);
        let after_idx = validate_blob_cursor(args.cursor.as_deref(), &filter_hash, &live_blob)?;
        let pairs = filter_path_symbols(&read.path_key, &live_blob, &args.query, syms, after_idx);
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

    fn remove_missing_path_if_writable(&self, rel_path: &str, allow_cache_refresh: bool) {
        if !allow_cache_refresh {
            return;
        }
        if let Ok(CacheOpenResult::Ready(mut c)) = WorktreeCache::open_existing(
            &self.cache_db_path,
            &self.project_id,
            &self.root_id,
            false,
        ) {
            let _ = c.remove_file(rel_path);
        }
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "candidate verification coordinates cache, live reads, deadline, and skip counters"
    )]
    fn verify_recall_candidates(
        &self,
        cache: &mut WorktreeCache,
        args: &RecallArgs,
        after_idx: Option<usize>,
        is_continuation: bool,
        allow_cache_refresh: bool,
        now_secs: i64,
        start: Instant,
        skipped: &mut SkippedCounts,
    ) -> Result<VerifiedRecallPage, DomainError> {
        let mut candidates = cache.search_candidates(
            &args.query,
            None,
            args.include_calls,
            MAX_RECALL_CANDIDATES,
        )?;

        if !is_continuation && allow_cache_refresh {
            let refreshed =
                self.refresh_stale_candidates(cache, &candidates, now_secs, start, skipped)?;
            if refreshed {
                candidates = cache.search_candidates(
                    &args.query,
                    None,
                    args.include_calls,
                    MAX_RECALL_CANDIDATES,
                )?;
            }
        }

        let meta = cache.read_meta()?;
        let pairs = self.emit_verified_candidates(candidates, after_idx, start, skipped);
        Ok((pairs, (meta.incarnation, meta.generation)))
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
            let live_blob = live_blob_for_path(&self.root_path, &self.git, &cand.symbol.path_key);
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
                &self.root_path,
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
        after_idx: Option<usize>,
        start: Instant,
        skipped: &mut SkippedCounts,
    ) -> Vec<(String, SymbolHit)> {
        let mut verified_blobs: BTreeMap<String, Result<String, FileSkipReason>> = BTreeMap::new();
        let mut pairs = Vec::new();
        for (idx, cand) in candidates.into_iter().enumerate() {
            if after_idx.is_some_and(|a| idx <= a) {
                continue;
            }
            let path = &cand.symbol.path_key;
            let unverified = !verified_blobs.contains_key(path);
            let over_cap = verified_blobs.len() >= MAX_FILE_VALIDATIONS_PER_PAGE
                || start.elapsed() >= L2_SERVICE_DEADLINE;
            if unverified && over_cap {
                skipped.discovery_limit += 1;
                break;
            }
            if unverified {
                let check = verify_live_blob(&self.root_path, &self.git, path);
                verified_blobs.insert(path.clone(), check);
            }
            match verified_blobs.get(path) {
                Some(Ok(live_blob))
                    if *live_blob == cand.symbol.blob_id
                        && cand.symbol.parser_version == PARSER_VERSION =>
                {
                    pairs.push((
                        idx.to_string(),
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
        pairs
    }
}

fn filter_path_symbols(
    path_key: &str,
    live_blob: &str,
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
                    path: path_key.to_owned(),
                    blob: live_blob.to_owned(),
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

/// Converts source-ordered symbol rows into keyset-paginated `(ordinal, SymbolHit)` pairs.
pub(super) fn symbols_to_pairs(
    path_key: &str,
    live_blob: &str,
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
                    path: path_key.to_owned(),
                    blob: live_blob.to_owned(),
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
