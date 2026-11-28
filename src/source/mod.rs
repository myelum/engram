//! L2 source verification engine: verified `recall`, `outline`, `index`, and live evidence checks.

mod cursors;
pub mod discovery;
pub mod git;
pub mod parser;
pub mod paths;
pub mod policy;
mod recall;

use std::collections::BTreeSet;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use crate::contract::{
    Coverage, DEFAULT_OUTLINE_LIMIT, DomainError, EffectiveBudget, ErrorCode, EvidenceFreshness,
    IndexArgs, IndexData, OutlineArgs, SkippedCounts, validate_limit_with_default,
};
use crate::source::cursors::{
    build_index_cursor, empty_partial_recall, encode_fixed_envelope, read_live_with_retry,
    validate_blob_cursor, validate_index_cursor, verify_live_blob,
};
use crate::source::discovery::{
    PublishFileInput, RefreshOutcome, RefreshTarget, enumerate_eligible_files,
    publish_verified_read, refresh_single_file,
};
use crate::source::git::{GitWorktreeInfo, hash_working_blob, inspect_git_worktree};
use crate::source::parser::PARSER_VERSION;
use crate::source::paths::{
    FileSkipReason, RootHandle, SourceLanguage, VerifiedFileRead, language_for_path,
    read_confined_file,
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

/// L2 worktree source engine bound to one verified root directory handle and its isolated `cache.db`.
pub struct SourceEngine {
    pub(super) root: RootHandle,
    pub(super) cache_db_path: PathBuf,
    pub(super) project_id: String,
    pub(super) root_id: String,
    pub(super) git: GitWorktreeInfo,
    warm_cache: std::cell::RefCell<Option<(bool, WorktreeCache)>>,
}

impl SourceEngine {
    /// Opens and authenticates the bound root handle against `expected_root_fs_id` and initializes an L2 engine.
    pub fn new(
        root_path: PathBuf,
        cache_db_path: PathBuf,
        project_id: String,
        root_id: String,
        expected_root_fs_id: String,
    ) -> Result<Self, DomainError> {
        let root = RootHandle::open(root_path, &expected_root_fs_id)?;
        let git = inspect_git_worktree(root.path());
        Ok(Self {
            root,
            cache_db_path,
            project_id,
            root_id,
            git,
            warm_cache: std::cell::RefCell::new(None),
        })
    }

    /// Verifies historical memory evidence against the bound root handle's live working bytes
    /// under uniform ignore policy, root confinement, size, symlink, and 50 ms deadline guards
    /// (`ARCHITECTURE.md:159, 165`).
    #[must_use]
    pub fn verify_evidence(&self, rel_path: &str, expected_blob: &str) -> EvidenceFreshness {
        let start = Instant::now();
        let policy = Some(self.git.common_dir.as_deref());
        match read_confined_file(&self.root, rel_path, false, policy) {
            Ok(read) => {
                if start.elapsed() >= L2_SERVICE_DEADLINE {
                    return EvidenceFreshness::Unknown;
                }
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

    /// Executes `index`: preflights worst-case receipt BEFORE touching/creating `cache.db`, then
    /// refreshes one path or one deterministic discovery page of `cache.db`.
    pub fn index(
        &self,
        args: &IndexArgs,
        now_secs: i64,
        budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        preflight_worst_case_index_budget(args.path.is_none(), budget)?;
        // Drop any warm handle we hold so exclusive rebuild can quiesce cleanly within this process.
        self.drop_warm_cache();
        let mut cache = self.open_writable_cache()?;
        let mut skipped = SkippedCounts::default();

        if let Some(rel_path) = &args.path {
            return self.index_single_path(cache, rel_path, now_secs, &mut skipped, budget);
        }

        let meta = cache.read_meta()?;
        let resume = validate_index_cursor(args.cursor.as_deref(), &meta.incarnation)?;
        let all = enumerate_eligible_files(&self.root, &self.git);
        let remaining = match resume {
            Some(rk) => rk.slice_after(all)?,
            None => all,
        };

        let has_more = remaining.len() > INDEX_PAGE_SIZE;
        let page: Vec<(String, Option<String>)> =
            remaining.into_iter().take(INDEX_PAGE_SIZE).collect();

        let (checked, indexed, last_path) =
            self.index_page(&mut cache, page, now_secs, &mut skipped)?;
        if !has_more {
            self.prune_deleted_cached_paths(&mut cache)?;
        }

        let next_cursor = has_more
            .then(|| build_index_cursor(meta.incarnation, &last_path))
            .transpose()?;
        encode_fixed_envelope(
            &IndexData {
                checked,
                indexed,
                skipped,
                next_cursor,
            },
            has_more,
            budget,
        )
    }

    fn index_single_path(
        &self,
        mut cache: WorktreeCache,
        rel_path: &str,
        now_secs: i64,
        skipped: &mut SkippedCounts,
        budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        let target = RefreshTarget {
            rel_path,
            index_oid: None,
            now_secs,
        };
        let outcome = match refresh_single_file(&self.root, &self.git, &mut cache, target, skipped)
        {
            Ok(v) => v,
            Err(e) if e.code == ErrorCode::Corrupt => {
                drop(cache);
                let mut rebuilt = self.rebuild_corrupt_writable_cache()?;
                refresh_single_file(
                    &self.root,
                    &self.git,
                    &mut rebuilt,
                    RefreshTarget {
                        rel_path,
                        index_oid: None,
                        now_secs,
                    },
                    skipped,
                )?
            }
            Err(e) => return Err(e),
        };
        let indexed = u32::from(matches!(outcome, RefreshOutcome::Published(_)));
        encode_fixed_envelope(
            &IndexData {
                checked: 1,
                indexed,
                skipped: skipped.clone(),
                next_cursor: None,
            },
            false,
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
        let start = Instant::now();
        let limit = validate_limit_with_default(args.limit, DEFAULT_OUTLINE_LIMIT)?;
        let mut skipped = SkippedCounts::default();
        let Some(lang) = language_for_path(&args.path) else {
            return Err(DomainError::new(
                ErrorCode::InvalidInput,
                "unsupported source language extension for outline",
            ));
        };

        let can_publish = allow_cache_refresh && args.cursor.is_none();
        let (read, pre_io_gen) = match self.read_resolved_live_with_gen(&args.path, can_publish) {
            Ok(pair) => pair,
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
        let filter_hash = digest_filter(&[
            &self.root_id,
            &PARSER_VERSION.to_string(),
            &read.path_key,
            if args.include_calls { "1" } else { "0" },
        ]);
        let after_idx =
            validate_blob_cursor(args.cursor.as_deref(), "outline", &filter_hash, &live_blob)?;

        let deadline = start + L2_SERVICE_DEADLINE;
        if Instant::now() >= deadline {
            skipped.discovery_limit += 1;
            return empty_partial_recall(skipped, budget);
        }

        let symbols = self.resolve_verified_file_symbols(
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
        // Revalidate interactive deadline and live path binding/blob before emitting spans.
        if Instant::now() >= deadline {
            skipped.busy += 1;
            return empty_partial_recall(skipped, budget);
        }
        if !self.revalidate_live_blob(&read.path_key, &live_blob) {
            skipped.busy += 1;
            return empty_partial_recall(skipped, budget);
        }

        let pairs = symbols_to_pairs(symbols, after_idx);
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
                &self.root,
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
        let live_set: BTreeSet<String> = enumerate_eligible_files(&self.root, &self.git)
            .into_iter()
            .map(|(p, _)| p)
            .collect();
        for (cached_path, file_gen) in cache.list_cached_path_gens()? {
            if !live_set.contains(&cached_path) {
                let _ = cache.remove_file_fenced(&cached_path, file_gen)?;
            }
        }
        Ok(())
    }

    /// Resolves exact OS `pathKey` before peeking `file_gen`, then reads live bytes with retry.
    pub(super) fn read_resolved_live_with_gen(
        &self,
        rel_path: &str,
        can_publish: bool,
    ) -> Result<(VerifiedFileRead, Option<u64>), FileSkipReason> {
        let policy = Some(self.git.common_dir.as_deref());
        let resolved_key =
            crate::source::paths::resolve_confined_spelling(&self.root, rel_path, policy)?;
        let pre_io_gen = self.peek_file_gen(&resolved_key, can_publish);
        let read = read_live_with_retry(&self.root, &self.git, &resolved_key)?;
        Ok((read, pre_io_gen))
    }

    pub(super) fn peek_file_gen(&self, rel_path: &str, writable: bool) -> Option<u64> {
        if !writable {
            return None;
        }
        let cache = match self.checkout_cache(true) {
            Ok(CacheOpenResult::Ready(c)) => c,
            _ => return None,
        };
        let fg = cache.get_file(rel_path).ok().flatten().map(|r| r.file_gen);
        self.return_cache(true, cache);
        fg
    }

    pub(super) fn revalidate_live_blob(&self, path_key: &str, expected_blob: &str) -> bool {
        verify_live_blob(&self.root, &self.git, path_key)
            .ok()
            .as_deref()
            == Some(expected_blob)
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "resolves verified cached vs in-memory symbols using pre-IO file_gen fence"
    )]
    pub(super) fn resolve_verified_file_symbols(
        &self,
        read: &VerifiedFileRead,
        live_blob: &str,
        lang: SourceLanguage,
        include_calls: bool,
        can_publish: bool,
        pre_io_gen: Option<u64>,
        now_secs: i64,
        deadline: Option<Instant>,
        skipped: &mut SkippedCounts,
    ) -> Result<Vec<CachedSymbolRow>, DomainError> {
        if let Some(rows) = self.try_cache_file_symbols(
            read,
            live_blob,
            lang,
            include_calls,
            can_publish,
            pre_io_gen,
            now_secs,
            skipped,
        )? {
            return Ok(rows);
        }

        let text = std::str::from_utf8(&read.bytes)
            .map_err(|_| DomainError::new(ErrorCode::InvalidInput, "file is not valid UTF-8"))?;
        let extracted = match parser::extract_symbols_with_deadline(lang, text, deadline) {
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
        reason = "checks or publishes warm cache connection with pre-IO file_gen and single-tx read"
    )]
    fn try_cache_file_symbols(
        &self,
        read: &VerifiedFileRead,
        live_blob: &str,
        lang: SourceLanguage,
        include_calls: bool,
        can_publish: bool,
        pre_io_gen: Option<u64>,
        now_secs: i64,
        skipped: &mut SkippedCounts,
    ) -> Result<Option<Vec<CachedSymbolRow>>, DomainError> {
        let mut cache = match self.checkout_cache(can_publish)? {
            CacheOpenResult::Ready(c) => c,
            CacheOpenResult::Busy => {
                skipped.busy += 1;
                return Ok(None);
            }
            CacheOpenResult::NeedsRebuild => return Ok(None),
        };
        if let Ok(Some(rows)) = cache.list_verified_file_symbols(
            &read.path_key,
            live_blob,
            PARSER_VERSION,
            include_calls,
        ) {
            self.return_cache(can_publish, cache);
            return Ok(Some(rows));
        }
        if !can_publish {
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
                    expected_file_gen: pre_io_gen,
                    now_secs,
                },
                &mut cache,
                skipped,
            ),
            Ok(RefreshOutcome::Published(_) | RefreshOutcome::Unchanged)
        );
        let res = if published {
            cache
                .list_verified_file_symbols(
                    &read.path_key,
                    live_blob,
                    PARSER_VERSION,
                    include_calls,
                )
                .ok()
                .flatten()
        } else {
            None
        };
        self.return_cache(true, cache);
        Ok(res)
    }

    pub(super) fn drop_warm_cache(&self) {
        let _ = self.warm_cache.borrow_mut().take();
    }

    fn checkout_cache(&self, writable: bool) -> Result<CacheOpenResult, DomainError> {
        if let Some((was_writable, cache)) = self.warm_cache.borrow_mut().take()
            && (!writable || was_writable)
            && self.cache_db_path.exists()
            && cache.read_meta().is_ok()
        {
            return Ok(CacheOpenResult::Ready(cache));
        }
        self.open_cache_for_recall(writable)
    }

    fn return_cache(&self, writable: bool, cache: WorktreeCache) {
        *self.warm_cache.borrow_mut() = Some((writable, cache));
    }

    fn rebuild_corrupt_writable_cache(&self) -> Result<WorktreeCache, DomainError> {
        match WorktreeCache::rebuild_if_corrupt_quiesced(
            &self.cache_db_path,
            &self.project_id,
            &self.root_id,
        )? {
            CacheOpenResult::Ready(c) => Ok(c),
            CacheOpenResult::Busy | CacheOpenResult::NeedsRebuild => Err(DomainError::new(
                ErrorCode::Busy,
                "worktree cache is busy; retry index shortly",
            )),
        }
    }

    fn open_writable_cache(&self) -> Result<WorktreeCache, DomainError> {
        match WorktreeCache::open_existing(
            &self.cache_db_path,
            &self.project_id,
            &self.root_id,
            false,
        )? {
            CacheOpenResult::Ready(c) => Ok(c),
            CacheOpenResult::Busy => Err(DomainError::new(
                ErrorCode::Busy,
                "worktree cache is busy with another operation",
            )),
            CacheOpenResult::NeedsRebuild => match WorktreeCache::open_or_rebuild_quiesced(
                &self.cache_db_path,
                &self.project_id,
                &self.root_id,
            )? {
                CacheOpenResult::Ready(c) => Ok(c),
                CacheOpenResult::Busy | CacheOpenResult::NeedsRebuild => Err(DomainError::new(
                    ErrorCode::Busy,
                    "worktree cache is busy; retry index shortly",
                )),
            },
        }
    }

    pub(super) fn open_cache_for_recall(
        &self,
        allow_cache_refresh: bool,
    ) -> Result<CacheOpenResult, DomainError> {
        self.drop_warm_cache();
        match WorktreeCache::open_existing(
            &self.cache_db_path,
            &self.project_id,
            &self.root_id,
            !allow_cache_refresh,
        )? {
            CacheOpenResult::Ready(c) => Ok(CacheOpenResult::Ready(c)),
            CacheOpenResult::Busy => Ok(CacheOpenResult::Busy),
            CacheOpenResult::NeedsRebuild if allow_cache_refresh => {
                WorktreeCache::open_or_rebuild_quiesced(
                    &self.cache_db_path,
                    &self.project_id,
                    &self.root_id,
                )
            }
            CacheOpenResult::NeedsRebuild => Ok(CacheOpenResult::NeedsRebuild),
        }
    }
}

fn preflight_worst_case_index_budget(
    paged: bool,
    budget: EffectiveBudget,
) -> Result<(), DomainError> {
    let worst_skips = SkippedCounts {
        secret: 999,
        too_large: 999,
        parse_error: 999,
        non_utf8: 999,
        denied: 999,
        busy: 999,
        discovery_limit: 999,
        needs_index: 999,
    };
    let _ = encode_fixed_envelope(
        &IndexData {
            checked: 999,
            indexed: 999,
            skipped: worst_skips,
            next_cursor: paged.then(|| "X".repeat(384)),
        },
        paged,
        budget,
    )?;
    Ok(())
}
