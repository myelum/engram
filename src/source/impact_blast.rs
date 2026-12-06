//! Source/FS/read-only-L2 collectors for D923 `engram impact --blast`.
//!
//! Strictly read-only: never writes `cache.db`, never creates missing WAL sidecars, and
//! live-validates every cross-file caller against its cached blob and parser version.

use std::collections::BTreeMap;
use std::time::Instant;

use crate::contract::{ImpactCacheStatus, ImpactCaller, ImpactSymbol};
use crate::core::impact_blast::{
    RawCaller, RawSymbol, caller_query_names, rank_blast_callers, select_blast_symbols,
};
use crate::source::cursors::verify_live_blob;
use crate::source::git::hash_working_blob;
pub use crate::source::impact_git::{GitCoChangeHandle, empty_co_changed};
use crate::source::parser::PARSER_VERSION;
use crate::source::paths::read_confined_file;
use crate::source::{MAX_FILE_VALIDATIONS_PER_PAGE, SourceEngine};
use crate::store::cache::{CacheOpenResult, CachedSymbolRow, WorktreeCache};
use crate::store::has_missing_sidecars;

/// Max symbols queried per target file for cross-file call sites.
const MAX_CALLER_QUERY_SYMBOLS: usize = 16;
/// Max declared symbols read per file from `cache.db` before filtering to public/top-level.
const FILE_SYMBOLS_FETCH: usize = 64;
/// Bounded call-site overfetch per queried symbol name.
const CALLERS_PER_SYMBOL_FETCH: usize = 16;

/// Root-confined repository sentinel flags passed into pure gate calculation.
#[derive(Debug, Clone, Default)]
pub struct RepoGateSignals {
    pub has_no_egress_sentinel: bool,
    pub wincheck_script: Option<String>,
}

/// Live UTF-8 working file text and blob digest read once under root confinement.
#[derive(Debug, Clone)]
pub struct LiveFileBlastInfo {
    pub path_key: String,
    pub text: String,
    pub blob_id: String,
}

/// Read-only L2 cache lookup outcome for one target path.
#[derive(Debug, Clone)]
pub struct CacheFileBlast {
    pub cache_status: ImpactCacheStatus,
    pub symbols: Vec<ImpactSymbol>,
    pub callers: Vec<ImpactCaller>,
}

/// Shared per-request call-site query cache and live-validation state for cross-file callers.
struct CallerValidator {
    call_cache: BTreeMap<String, Option<Vec<CachedSymbolRow>>>,
    live_blobs: BTreeMap<String, Option<String>>,
    validated_files: usize,
}

impl CallerValidator {
    fn new(targets: &[(String, Option<&LiveFileBlastInfo>)]) -> Self {
        let live_blobs = targets
            .iter()
            .filter_map(|(_, info)| {
                info.map(|live| (live.path_key.clone(), Some(live.blob_id.clone())))
            })
            .collect();
        Self {
            call_cache: BTreeMap::new(),
            live_blobs,
            validated_files: 0,
        }
    }

    fn cached_sites(
        &mut self,
        cache: &WorktreeCache,
        sym_name: &str,
    ) -> Option<&[CachedSymbolRow]> {
        if !self.call_cache.contains_key(sym_name) {
            let fetched = cache
                .graph_call_sites(sym_name, CALLERS_PER_SYMBOL_FETCH)
                .ok();
            self.call_cache.insert(sym_name.to_owned(), fetched);
        }
        self.call_cache.get(sym_name).and_then(|v| v.as_deref())
    }

    /// True iff `site` matches the current parser version and the live working file's blob digest.
    fn verify(&mut self, engine: &SourceEngine, site: &CachedSymbolRow) -> bool {
        if site.parser_version != PARSER_VERSION {
            return false;
        }
        if !self.live_blobs.contains_key(&site.path_key) {
            if self.validated_files >= MAX_FILE_VALIDATIONS_PER_PAGE {
                return false;
            }
            self.validated_files += 1;
            let blob = verify_live_blob(&engine.root, &engine.git, &site.path_key).ok();
            self.live_blobs.insert(site.path_key.clone(), blob);
        }
        self.live_blobs
            .get(&site.path_key)
            .and_then(|b| b.as_deref())
            == Some(site.blob_id.as_str())
    }
}

impl SourceEngine {
    /// Probes root-confined repository sentinel files used by deterministic gate recipes.
    #[must_use]
    pub fn repo_gate_signals(&self) -> RepoGateSignals {
        let wincheck_script = if self.confined_exists("wincheck.sh") {
            Some("./wincheck.sh".to_owned())
        } else if self.confined_exists("scripts/wincheck.sh") {
            Some("scripts/wincheck.sh".to_owned())
        } else {
            None
        };
        RepoGateSignals {
            has_no_egress_sentinel: self.confined_exists(".engram/no-egress"),
            wincheck_script,
        }
    }

    /// Reads one root-confined UTF-8 file and computes its working-byte blob digest.
    #[must_use]
    pub fn read_live_blast_file(&self, rel: &str) -> Option<LiveFileBlastInfo> {
        let policy = Some(self.git.common_dir.as_deref());
        let read = read_confined_file(&self.root, rel, true, policy).ok()?;
        let blob_id = hash_working_blob(self.git.blob_alg, &read.bytes);
        let text = String::from_utf8(read.bytes).ok()?;
        Some(LiveFileBlastInfo {
            path_key: read.path_key,
            text,
            blob_id,
        })
    }

    /// Opens `cache.db` strictly read-only once and extracts symbols + live-validated cross-file
    /// callers for each target path under `deadline`. Never creates, rebuilds, or mutates
    /// `cache.db` (nor creates missing WAL sidecars on writable directories).
    #[must_use]
    pub fn collect_cache_blast(
        &self,
        targets: &[(String, Option<&LiveFileBlastInfo>)],
        deadline: Instant,
    ) -> (Vec<CacheFileBlast>, bool) {
        if self.cache_db_path.exists() && has_missing_sidecars(&self.cache_db_path) {
            return (
                targets
                    .iter()
                    .map(|_| empty_cache_blast(ImpactCacheStatus::Stale))
                    .collect(),
                true,
            );
        }
        let opened = WorktreeCache::open_existing(
            &self.cache_db_path,
            &self.project_id,
            &self.root_id,
            true,
        );
        let cache = match opened {
            Ok(CacheOpenResult::Ready(c)) => c,
            Ok(CacheOpenResult::Busy | CacheOpenResult::Unreadable(_)) | Err(_) => {
                return (
                    targets
                        .iter()
                        .map(|_| empty_cache_blast(ImpactCacheStatus::Stale))
                        .collect(),
                    true,
                );
            }
            Ok(CacheOpenResult::NeedsRebuild) => {
                return (
                    targets
                        .iter()
                        .map(|_| empty_cache_blast(ImpactCacheStatus::Missing))
                        .collect(),
                    false,
                );
            }
        };

        let mut validator = CallerValidator::new(targets);
        let mut out = Vec::with_capacity(targets.len());
        let mut incomplete = false;

        for (_, info) in targets {
            let (entry, degraded) =
                self.collect_one_file_blast(&cache, *info, &mut validator, deadline);
            incomplete |= degraded;
            out.push(entry);
        }
        (out, incomplete)
    }

    fn collect_one_file_blast(
        &self,
        cache: &WorktreeCache,
        info: Option<&LiveFileBlastInfo>,
        validator: &mut CallerValidator,
        deadline: Instant,
    ) -> (CacheFileBlast, bool) {
        let Some(live) = info else {
            return (empty_cache_blast(ImpactCacheStatus::Stale), false);
        };
        let rows = match cache.list_file_symbols(
            &live.path_key,
            &live.blob_id,
            PARSER_VERSION,
            FILE_SYMBOLS_FETCH,
        ) {
            Ok(Some(rows)) => rows,
            Ok(None) => return (empty_cache_blast(ImpactCacheStatus::Stale), false),
            Err(_) => return (empty_cache_blast(ImpactCacheStatus::Stale), true),
        };
        let raw_syms: Vec<RawSymbol> = rows
            .into_iter()
            .map(|r| RawSymbol {
                name: r.name,
                kind: r.kind,
                signature: r.signature,
                first_line: r.first_line,
                enclosing_symbol: r.enclosing_symbol,
            })
            .collect();
        let symbols = select_blast_symbols(&raw_syms);
        let query_names = caller_query_names(&symbols, MAX_CALLER_QUERY_SYMBOLS);
        let (raw_callers, degraded) =
            self.fetch_verified_callers(cache, &live.path_key, &query_names, validator, deadline);
        let callers = rank_blast_callers(&live.path_key, raw_callers);
        let cache_status = if degraded {
            ImpactCacheStatus::Stale
        } else {
            ImpactCacheStatus::Fresh
        };
        (
            CacheFileBlast {
                cache_status,
                symbols,
                callers,
            },
            degraded,
        )
    }

    fn fetch_verified_callers(
        &self,
        cache: &WorktreeCache,
        target_path_key: &str,
        query_names: &[String],
        validator: &mut CallerValidator,
        deadline: Instant,
    ) -> (Vec<RawCaller>, bool) {
        let mut raw_callers = Vec::new();
        let mut degraded = false;
        for sym_name in query_names {
            if Instant::now() >= deadline {
                return (raw_callers, true);
            }
            let sites = validator
                .cached_sites(cache, sym_name)
                .map(<[CachedSymbolRow]>::to_vec);
            let Some(sites) = sites else {
                degraded = true;
                continue;
            };
            let (hit_deadline, had_stale) = self.append_verified_sites(
                &sites,
                target_path_key,
                validator,
                deadline,
                &mut raw_callers,
            );
            degraded |= had_stale || hit_deadline;
            if hit_deadline {
                return (raw_callers, true);
            }
        }
        (raw_callers, degraded)
    }

    fn append_verified_sites(
        &self,
        sites: &[CachedSymbolRow],
        target_path_key: &str,
        validator: &mut CallerValidator,
        deadline: Instant,
        out: &mut Vec<RawCaller>,
    ) -> (bool, bool) {
        let mut had_stale = false;
        for site in sites {
            if site.path_key == target_path_key {
                continue;
            }
            if Instant::now() >= deadline {
                return (true, had_stale);
            }
            if validator.verify(self, site) {
                out.push(RawCaller {
                    path: site.path_key.clone(),
                    symbol: site.name.clone(),
                    enclosing_symbol: site.enclosing_symbol.clone(),
                    line: site.first_line,
                });
            } else {
                had_stale = true;
            }
        }
        (false, had_stale)
    }
}

fn empty_cache_blast(status: ImpactCacheStatus) -> CacheFileBlast {
    CacheFileBlast {
        cache_status: status,
        symbols: Vec::new(),
        callers: Vec::new(),
    }
}
