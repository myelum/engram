//! L2 source verification engine: verified `recall`, `outline`, `index`, and live evidence checks.

pub mod discovery;
pub mod git;
pub mod parser;
pub mod paths;

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use crate::contract::{
    Coverage, CursorPayload, DomainError, EffectiveBudget, EnvelopeOk, ErrorCode, ErrorDetails,
    EvidenceFreshness, IndexArgs, IndexData, OutlineArgs, RecallArgs, RecallData, SkippedCounts,
    SymbolHit, WIRE_VERSION, decode_cursor, encode_cursor, encode_envelope_with_lf, fits,
    validate_limit,
};
use crate::source::discovery::{
    RefreshOutcome, RefreshTarget, enumerate_eligible_files, refresh_single_file,
    run_bounded_discovery,
};
use crate::source::git::{GitWorktreeInfo, hash_working_blob, inspect_git_worktree};
use crate::source::parser::{PARSER_VERSION, extract_symbols};
use crate::source::paths::{
    FileSkipReason, VerifiedFileRead, language_for_path, read_confined_file,
    resolve_confined_spelling,
};
use crate::store::cache::{CacheOpenResult, CachedSymbolRow, SearchCandidate, WorktreeCache};
use crate::store::ledger_read::{digest_filter, pack_paged_list};

/// Target service deadline for interactive `recall` / `outline` refreshes (`ARCHITECTURE.md:165`).
pub const L2_SERVICE_DEADLINE: Duration = Duration::from_millis(50);
/// Maximum symbol candidates inspected per `recall` query (`ARCHITECTURE.md:150`).
pub const MAX_RECALL_CANDIDATES: usize = 64;
/// Maximum distinct files verified against live bytes per `recall` page (`ARCHITECTURE.md:150`).
pub const MAX_FILE_VALIDATIONS_PER_PAGE: usize = 16;
/// Number of files processed per `index` discovery page.
pub const INDEX_PAGE_SIZE: usize = 64;

/// Verified recall page items paired with the cache `(incarnation, generation)` tag.
type VerifiedRecallPage = (Vec<(String, SymbolHit)>, (String, u64));

/// L2 worktree source engine bound to one registered root and its isolated `cache.db`.
pub struct SourceEngine {
    root_path: PathBuf,
    cache_db_path: PathBuf,
    project_id: String,
    root_id: String,
    git: GitWorktreeInfo,
}

impl SourceEngine {
    /// Creates an L2 engine bound to one registered worktree root.
    #[must_use]
    pub fn new(
        root_path: PathBuf,
        cache_db_path: PathBuf,
        project_id: String,
        root_id: String,
    ) -> Self {
        let git = inspect_git_worktree(&root_path);
        Self {
            root_path,
            cache_db_path,
            project_id,
            root_id,
            git,
        }
    }

    /// Verifies historical memory evidence against the registered worktree's live working bytes
    /// under root confinement, size, and symlink guards (`ARCHITECTURE.md:159`).
    #[must_use]
    pub fn verify_evidence(&self, rel_path: &str, expected_blob: &str) -> EvidenceFreshness {
        match read_confined_file(&self.root_path, rel_path, false) {
            Ok(read) => {
                let alg = if expected_blob.starts_with("sha1:") {
                    git::BlobHashAlg::Sha1
                } else if expected_blob.starts_with("sha256:") {
                    git::BlobHashAlg::Sha256
                } else {
                    self.git.blob_alg
                };
                if hash_working_blob(alg, &read.bytes) == expected_blob {
                    EvidenceFreshness::Matching
                } else {
                    EvidenceFreshness::Changed
                }
            }
            Err(FileSkipReason::Missing) => EvidenceFreshness::Missing,
            Err(_) => EvidenceFreshness::Unknown,
        }
    }

    /// Executes `index`: refreshes one path or one deterministic discovery page of `cache.db`.
    pub fn index(
        &self,
        args: &IndexArgs,
        now_secs: i64,
        budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        let mut cache = self.open_writable_cache()?;
        let mut skipped = SkippedCounts::default();

        if let Some(rel_path) = &args.path {
            let outcome = refresh_single_file(
                &self.root_path,
                &self.git,
                &mut cache,
                RefreshTarget {
                    rel_path,
                    index_oid: None,
                    now_secs,
                },
                &mut skipped,
            )?;
            let indexed = u32::from(matches!(outcome, RefreshOutcome::Published(_)));
            return encode_fixed_envelope(
                &IndexData {
                    checked: 1,
                    indexed,
                    skipped,
                    next_cursor: None,
                },
                budget,
            );
        }

        let meta = cache.read_meta()?;
        let after_path = validate_index_cursor(args.cursor.as_deref(), &meta.incarnation)?;
        let remaining: Vec<(String, Option<String>)> =
            enumerate_eligible_files(&self.root_path, &self.git)
                .into_iter()
                .filter(|(p, _)| after_path.as_deref().is_none_or(|ak| p.as_str() > ak))
                .collect();

        let has_more = remaining.len() > INDEX_PAGE_SIZE;
        let page: Vec<(String, Option<String>)> =
            remaining.into_iter().take(INDEX_PAGE_SIZE).collect();
        let (checked, indexed, last_path) =
            self.index_page(&mut cache, page, now_secs, &mut skipped)?;
        if !has_more {
            self.prune_deleted_cached_paths(&mut cache)?;
        }

        let next_cursor = has_more
            .then(|| build_index_cursor(meta.incarnation, last_path))
            .transpose()?;
        encode_fixed_envelope(
            &IndexData {
                checked,
                indexed,
                skipped,
                next_cursor,
            },
            budget,
        )
    }

    /// Executes `outline`: verified symbol outline for one file in source order.
    pub fn outline(
        &self,
        args: &OutlineArgs,
        allow_cache_refresh: bool,
        now_secs: i64,
        budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        let limit = validate_limit(args.limit)?;
        let mut skipped = SkippedCounts::default();
        let Some(lang) = language_for_path(&args.path) else {
            return Err(DomainError::new(
                ErrorCode::InvalidInput,
                "unsupported source language extension for outline",
            ));
        };

        let read = match read_live_with_retry(&self.root_path, &args.path) {
            Ok(r) => r,
            Err(FileSkipReason::Missing) => {
                return Err(DomainError::new(
                    ErrorCode::NotFound,
                    "source file not found",
                ));
            }
            Err(reason) => {
                reason.record(&mut skipped);
                return empty_partial_recall(skipped, budget);
            }
        };

        let live_blob = hash_working_blob(self.git.blob_alg, &read.bytes);
        let filter_hash =
            digest_filter(&[&read.path_key, if args.include_calls { "1" } else { "0" }]);
        let after_idx = validate_blob_cursor(args.cursor.as_deref(), &filter_hash, &live_blob)?;

        let symbols = self.resolve_verified_file_symbols(
            &read,
            &live_blob,
            lang,
            args.include_calls,
            allow_cache_refresh,
            now_secs,
            &mut skipped,
        )?;
        let pairs = symbols_to_pairs(&read.path_key, &live_blob, symbols, after_idx);
        let coverage = if skipped.any() {
            Coverage::Partial
        } else {
            Coverage::Verified
        };
        pack_blob_paged_recall(
            "outline",
            pairs,
            filter_hash,
            live_blob,
            coverage,
            skipped,
            limit,
            budget,
        )
    }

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

    fn index_page(
        &self,
        cache: &mut WorktreeCache,
        page: Vec<(String, Option<String>)>,
        now_secs: i64,
        skipped: &mut SkippedCounts,
    ) -> Result<(u32, u32, String), DomainError> {
        let mut checked = 0u32;
        let mut indexed = 0u32;
        let mut last_path = String::new();
        for (rel_path, oid) in page {
            checked += 1;
            last_path = rel_path.clone();
            let outcome = refresh_single_file(
                &self.root_path,
                &self.git,
                cache,
                RefreshTarget {
                    rel_path: &rel_path,
                    index_oid: oid.as_deref(),
                    now_secs,
                },
                skipped,
            )?;
            if matches!(outcome, RefreshOutcome::Published(_)) {
                indexed += 1;
            }
        }
        Ok((checked, indexed, last_path))
    }

    fn prune_deleted_cached_paths(&self, cache: &mut WorktreeCache) -> Result<(), DomainError> {
        let live_set: BTreeSet<String> = enumerate_eligible_files(&self.root_path, &self.git)
            .into_iter()
            .map(|(p, _)| p)
            .collect();
        for cached_path in cache.list_cached_paths()? {
            if !live_set.contains(&cached_path) {
                let _ = cache.remove_file(&cached_path)?;
            }
        }
        Ok(())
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

    #[expect(
        clippy::too_many_arguments,
        reason = "resolves cached vs in-memory verified symbols for one live file"
    )]
    fn resolve_verified_file_symbols(
        &self,
        read: &VerifiedFileRead,
        live_blob: &str,
        lang: paths::SourceLanguage,
        include_calls: bool,
        allow_cache_refresh: bool,
        now_secs: i64,
        skipped: &mut SkippedCounts,
    ) -> Result<Vec<CachedSymbolRow>, DomainError> {
        if let Ok(CacheOpenResult::Ready(cache)) =
            WorktreeCache::open_existing(&self.cache_db_path, &self.project_id, &self.root_id, true)
            && let Ok(Some(row)) = cache.get_file(&read.path_key)
            && row.blob_id == live_blob
            && row.parser_version == PARSER_VERSION
        {
            return cache.list_file_symbols(&read.path_key, include_calls);
        }

        if allow_cache_refresh
            && let Ok(mut cache) = self.open_writable_cache()
            && let Ok(RefreshOutcome::Published(_) | RefreshOutcome::Unchanged) =
                refresh_single_file(
                    &self.root_path,
                    &self.git,
                    &mut cache,
                    RefreshTarget {
                        rel_path: &read.path_key,
                        index_oid: None,
                        now_secs,
                    },
                    skipped,
                )
            && let Ok(Some(row)) = cache.get_file(&read.path_key)
            && row.blob_id == live_blob
        {
            return cache.list_file_symbols(&read.path_key, include_calls);
        }

        let text = std::str::from_utf8(&read.bytes)
            .map_err(|_| DomainError::new(ErrorCode::InvalidInput, "file is not valid UTF-8"))?;
        let extracted = match extract_symbols(lang, text) {
            Ok(s) => s,
            Err(reason) => {
                reason.record(skipped);
                return Ok(Vec::new());
            }
        };
        Ok(extracted
            .into_iter()
            .filter(|s| include_calls || !s.is_call)
            .map(|s| CachedSymbolRow {
                rowid: 0,
                path_key: read.path_key.clone(),
                blob_id: live_blob.to_owned(),
                parser_version: PARSER_VERSION,
                kind: s.kind,
                is_call: s.is_call,
                name: s.name,
                enclosing_symbol: s.enclosing_symbol,
                signature: s.signature,
                first_line: s.first_line,
                last_line: s.last_line,
                ordinal: s.ordinal,
            })
            .collect())
    }

    fn open_writable_cache(&self) -> Result<WorktreeCache, DomainError> {
        match WorktreeCache::open_existing(
            &self.cache_db_path,
            &self.project_id,
            &self.root_id,
            false,
        )? {
            CacheOpenResult::Ready(c) => Ok(c),
            CacheOpenResult::NeedsRebuild => WorktreeCache::create_or_rebuild(
                &self.cache_db_path,
                &self.project_id,
                &self.root_id,
            ),
        }
    }

    fn open_cache_for_recall(
        &self,
        allow_cache_refresh: bool,
    ) -> Result<Option<WorktreeCache>, DomainError> {
        match WorktreeCache::open_existing(
            &self.cache_db_path,
            &self.project_id,
            &self.root_id,
            !allow_cache_refresh,
        )? {
            CacheOpenResult::Ready(c) => Ok(Some(c)),
            CacheOpenResult::NeedsRebuild if allow_cache_refresh => {
                Ok(Some(WorktreeCache::create_or_rebuild(
                    &self.cache_db_path,
                    &self.project_id,
                    &self.root_id,
                )?))
            }
            CacheOpenResult::NeedsRebuild => Ok(None),
        }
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

fn symbols_to_pairs(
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

#[expect(
    clippy::too_many_arguments,
    reason = "packs path-scoped recall/outline response with blob-bound cursor"
)]
fn pack_blob_paged_recall(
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

fn validate_index_cursor(
    cursor: Option<&str>,
    incarnation: &str,
) -> Result<Option<String>, DomainError> {
    let Some(tok) = cursor else {
        return Ok(None);
    };
    let parsed = decode_cursor(tok)
        .map_err(|_| DomainError::new(ErrorCode::StaleCursor, "invalid index cursor"))?;
    if parsed.op != "index" || parsed.incarnation.as_deref() != Some(incarnation) {
        return Err(DomainError::new(
            ErrorCode::StaleCursor,
            "index cursor stale for current cache incarnation",
        ));
    }
    Ok(Some(parsed.key))
}

fn build_index_cursor(incarnation: String, last_path: String) -> Result<String, DomainError> {
    encode_cursor(&CursorPayload {
        v: 1,
        op: "index".to_owned(),
        filter_hash: "all".to_owned(),
        snapshot: None,
        as_of: None,
        incarnation: Some(incarnation),
        generation: None,
        epoch: None,
        key: last_path,
    })
    .map_err(|_| DomainError::new(ErrorCode::InternalError, "cursor encode failed"))
}

fn validate_recall_cursor(
    cursor: Option<&str>,
    cache: &WorktreeCache,
    filter_hash: &str,
) -> Result<Option<usize>, DomainError> {
    let Some(tok) = cursor else {
        return Ok(None);
    };
    let meta = cache.read_meta()?;
    let parsed = decode_cursor(tok)
        .map_err(|_| DomainError::new(ErrorCode::StaleCursor, "invalid recall cursor"))?;
    if parsed.op != "recall"
        || parsed.filter_hash != filter_hash
        || parsed.incarnation.as_deref() != Some(meta.incarnation.as_str())
        || parsed.generation != Some(meta.generation)
    {
        return Err(DomainError::new(
            ErrorCode::StaleCursor,
            "recall cursor stale; cache generation changed",
        ));
    }
    let idx = parsed
        .key
        .parse::<usize>()
        .map_err(|_| DomainError::new(ErrorCode::StaleCursor, "invalid recall cursor offset"))?;
    Ok(Some(idx))
}

fn validate_blob_cursor(
    cursor: Option<&str>,
    expected_filter: &str,
    expected_blob: &str,
) -> Result<Option<usize>, DomainError> {
    let Some(tok) = cursor else {
        return Ok(None);
    };
    let parsed = decode_cursor(tok)
        .map_err(|_| DomainError::new(ErrorCode::StaleCursor, "invalid cursor"))?;
    if parsed.filter_hash != expected_filter || parsed.snapshot.as_deref() != Some(expected_blob) {
        return Err(DomainError::new(
            ErrorCode::StaleCursor,
            "cursor stale; file blob or filters changed",
        ));
    }
    let idx = parsed
        .key
        .parse::<usize>()
        .map_err(|_| DomainError::new(ErrorCode::StaleCursor, "invalid cursor key"))?;
    Ok(Some(idx))
}

fn read_live_with_retry(root: &Path, rel_path: &str) -> Result<VerifiedFileRead, FileSkipReason> {
    match read_confined_file(root, rel_path, true) {
        Err(FileSkipReason::Raced) => read_confined_file(root, rel_path, true),
        other => other,
    }
}

fn verify_live_blob(
    root: &Path,
    git: &GitWorktreeInfo,
    rel_path: &str,
) -> Result<String, FileSkipReason> {
    let (_, exact) = resolve_confined_spelling(root, rel_path)?;
    if exact != rel_path {
        return Err(FileSkipReason::Missing);
    }
    let read = read_live_with_retry(root, rel_path)?;
    Ok(hash_working_blob(git.blob_alg, &read.bytes))
}

fn live_blob_for_path(root: &Path, git: &GitWorktreeInfo, rel_path: &str) -> Option<String> {
    verify_live_blob(root, git, rel_path).ok()
}

fn empty_partial_recall(
    skipped: SkippedCounts,
    budget: EffectiveBudget,
) -> Result<String, DomainError> {
    encode_fixed_envelope(
        &RecallData {
            items: Vec::new(),
            coverage: Coverage::Partial,
            skipped,
            next_cursor: None,
        },
        budget,
    )
}

fn empty_verified_recall(
    skipped: SkippedCounts,
    budget: EffectiveBudget,
) -> Result<String, DomainError> {
    encode_fixed_envelope(
        &RecallData {
            items: Vec::new(),
            coverage: Coverage::Verified,
            skipped,
            next_cursor: None,
        },
        budget,
    )
}

fn encode_fixed_envelope<T: serde::Serialize>(
    data: &T,
    budget: EffectiveBudget,
) -> Result<String, DomainError> {
    let env = EnvelopeOk {
        v: WIRE_VERSION,
        ok: true,
        data,
        truncated: false,
    };
    let (encoded, meas) = encode_envelope_with_lf(&env)
        .map_err(|_| DomainError::new(ErrorCode::InternalError, "response encode failed"))?;
    if !fits(meas, budget) {
        return Err(DomainError::new(
            ErrorCode::BudgetTooSmall,
            "response exceeds requested budget",
        )
        .with_details(ErrorDetails {
            needed_tokens: Some(meas.tokens),
            needed_bytes: Some(meas.bytes),
            ..ErrorDetails::default()
        }));
    }
    Ok(encoded)
}
