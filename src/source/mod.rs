//! L2 source verification engine: verified `recall`, `outline`, `index`, and live evidence checks.

mod cursors;
pub mod discovery;
pub mod git;
pub mod parser;
pub mod paths;
mod recall;

use std::collections::BTreeSet;
use std::path::PathBuf;
use std::time::Duration;

use crate::contract::{
    Coverage, DomainError, EffectiveBudget, ErrorCode, IndexArgs, IndexData, OutlineArgs,
    SkippedCounts, validate_limit,
};
use crate::source::cursors::{
    build_index_cursor, empty_partial_recall, encode_fixed_envelope, read_live_with_retry,
    validate_blob_cursor, validate_index_cursor,
};
use crate::source::discovery::{
    PublishFileInput, RefreshOutcome, RefreshTarget, enumerate_eligible_files,
    publish_verified_read, refresh_single_file,
};
use crate::source::git::{GitWorktreeInfo, hash_working_blob, inspect_git_worktree};
use crate::source::parser::{PARSER_VERSION, extract_symbols};
use crate::source::paths::{
    FileSkipReason, VerifiedFileRead, language_for_path, read_confined_file,
};
use crate::source::recall::{pack_blob_paged_recall, symbols_to_pairs};
use crate::store::cache::{CacheOpenResult, CachedSymbolRow, WorktreeCache};
use crate::store::ledger_read::digest_filter;

/// Target service deadline for interactive `recall` / `outline` refreshes (`ARCHITECTURE.md:165`).
pub const L2_SERVICE_DEADLINE: Duration = Duration::from_millis(50);
/// Maximum symbol candidates inspected per `recall` query (`ARCHITECTURE.md:150`).
pub const MAX_RECALL_CANDIDATES: usize = 64;
/// Maximum distinct files verified against live bytes per `recall` page (`ARCHITECTURE.md:150`).
pub const MAX_FILE_VALIDATIONS_PER_PAGE: usize = 16;
/// Number of files processed per `index` discovery page.
pub const INDEX_PAGE_SIZE: usize = 64;

/// L2 worktree source engine bound to one registered root and its isolated `cache.db`.
pub struct SourceEngine {
    pub(super) root_path: PathBuf,
    pub(super) cache_db_path: PathBuf,
    pub(super) project_id: String,
    pub(super) root_id: String,
    pub(super) git: GitWorktreeInfo,
    warm_cache: std::cell::RefCell<Option<(bool, WorktreeCache)>>,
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
            warm_cache: std::cell::RefCell::new(None),
        }
    }

    /// Verifies historical memory evidence against the registered worktree's live working bytes
    /// under root confinement, size, and symlink guards (`ARCHITECTURE.md:159`).
    #[must_use]
    pub fn verify_evidence(
        &self,
        rel_path: &str,
        expected_blob: &str,
    ) -> crate::contract::EvidenceFreshness {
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
                    crate::contract::EvidenceFreshness::Matching
                } else {
                    crate::contract::EvidenceFreshness::Changed
                }
            }
            Err(FileSkipReason::Missing) => crate::contract::EvidenceFreshness::Missing,
            Err(_) => crate::contract::EvidenceFreshness::Unknown,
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
        reason = "resolves cached vs in-memory verified symbols for one live file"
    )]
    pub(super) fn resolve_verified_file_symbols(
        &self,
        read: &VerifiedFileRead,
        live_blob: &str,
        lang: paths::SourceLanguage,
        include_calls: bool,
        allow_cache_refresh: bool,
        now_secs: i64,
        skipped: &mut SkippedCounts,
    ) -> Result<Vec<CachedSymbolRow>, DomainError> {
        if let Some(rows) = self.try_cache_file_symbols(
            read,
            live_blob,
            lang,
            include_calls,
            allow_cache_refresh,
            now_secs,
            skipped,
        )? {
            return Ok(rows);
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

    #[expect(
        clippy::too_many_arguments,
        reason = "checks or refreshes warm cache connection for one already-verified file read"
    )]
    fn try_cache_file_symbols(
        &self,
        read: &VerifiedFileRead,
        live_blob: &str,
        lang: paths::SourceLanguage,
        include_calls: bool,
        allow_cache_refresh: bool,
        now_secs: i64,
        skipped: &mut SkippedCounts,
    ) -> Result<Option<Vec<CachedSymbolRow>>, DomainError> {
        let Some(mut cache) = self.checkout_cache(allow_cache_refresh)? else {
            return Ok(None);
        };
        let fresh = cache
            .get_file(&read.path_key)
            .ok()
            .flatten()
            .is_some_and(|r| r.blob_id == live_blob && r.parser_version == PARSER_VERSION);
        if fresh {
            let res = cache.list_file_symbols(&read.path_key, include_calls).ok();
            self.return_cache(allow_cache_refresh, cache);
            return Ok(res);
        }
        if !allow_cache_refresh {
            self.return_cache(false, cache);
            return Ok(None);
        }
        let published = matches!(
            publish_verified_read(
                PublishFileInput {
                    read,
                    blob_id: live_blob,
                    lang,
                    index_oid: None,
                    now_secs,
                },
                &mut cache,
                skipped,
            ),
            Ok(RefreshOutcome::Published(_) | RefreshOutcome::Unchanged)
        );
        let res = if published {
            cache.list_file_symbols(&read.path_key, include_calls).ok()
        } else {
            None
        };
        self.return_cache(true, cache);
        Ok(res)
    }

    fn checkout_cache(&self, writable: bool) -> Result<Option<WorktreeCache>, DomainError> {
        if let Some((was_writable, cache)) = self.warm_cache.borrow_mut().take()
            && (!writable || was_writable)
            && self.cache_db_path.exists()
            && cache.read_meta().is_ok()
        {
            return Ok(Some(cache));
        }
        self.open_cache_for_recall(writable)
    }

    fn return_cache(&self, writable: bool, cache: WorktreeCache) {
        *self.warm_cache.borrow_mut() = Some((writable, cache));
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

    pub(super) fn open_cache_for_recall(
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
