//! Source/FS/read-only-L2/bounded-git collectors for D923 `engram impact --blast`.
//!
//! Strictly read-only: never writes `cache.db`, never creates files, and sets
//! `GIT_OPTIONAL_LOCKS=0` so `git log` never acquires or creates `.git/index.lock`.

use std::collections::BTreeMap;
use std::io::Read;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};

use crate::contract::{ImpactCacheStatus, ImpactCaller, ImpactCoChange, ImpactSymbol};
use crate::core::impact_blast::{
    RawCaller, RawSymbol, caller_query_names, parse_co_changed, rank_blast_callers,
    select_blast_symbols,
};
use crate::source::SourceEngine;
use crate::source::git::hash_working_blob;
use crate::source::parser::PARSER_VERSION;
use crate::source::paths::read_confined_file;
use crate::store::cache::{CacheOpenResult, CachedSymbolRow, WorktreeCache};

/// Max symbols queried per target file for cross-file call sites.
const MAX_CALLER_QUERY_SYMBOLS: usize = 16;
/// Max declared symbols read per file from `cache.db` before filtering to public/top-level.
const FILE_SYMBOLS_FETCH: usize = 64;
/// Bounded call-site overfetch per queried symbol name.
const CALLERS_PER_SYMBOL_FETCH: usize = 16;
/// Hard byte cap on `git log --name-only` stdout (1 MiB).
const MAX_GIT_LOG_BYTES: u64 = 1_048_576;
/// Hard ceiling on waiting for the bounded `git log` child process.
const MAX_GIT_LOG_WAIT: Duration = Duration::from_millis(40);

/// Root-confined repository sentinel flags passed into pure gate calculation.
#[derive(Debug, Clone, Copy, Default)]
pub struct RepoGateSignals {
    pub has_no_egress_sentinel: bool,
    pub has_cargo_deny_toml: bool,
    pub has_wincheck_script: bool,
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

/// In-flight bounded `git log` child process collecting co-changed files in parallel with SQLite reads.
pub struct GitCoChangeHandle {
    child: Child,
    rx: Receiver<Vec<u8>>,
}

impl GitCoChangeHandle {
    /// Collects the bounded `git log` stdout before `deadline`, returning `(co_changed_map, timed_out)`.
    pub fn finish(
        mut self,
        target_paths: &[String],
        deadline: Instant,
    ) -> (BTreeMap<String, Vec<ImpactCoChange>>, bool) {
        let remaining = deadline
            .saturating_duration_since(Instant::now())
            .min(MAX_GIT_LOG_WAIT);
        match self.rx.recv_timeout(remaining) {
            Ok(bytes) => {
                let _ = self.child.wait();
                let stdout = String::from_utf8_lossy(&bytes);
                (parse_co_changed(&stdout, target_paths), false)
            }
            Err(_) => {
                let _ = self.child.kill();
                let _ = self.child.wait();
                (empty_co_changed(target_paths), true)
            }
        }
    }
}

impl SourceEngine {
    /// Probes root-confined repository sentinel files used by deterministic gate recipes.
    #[must_use]
    pub fn repo_gate_signals(&self) -> RepoGateSignals {
        RepoGateSignals {
            has_no_egress_sentinel: self.confined_exists(".engram/no-egress"),
            has_cargo_deny_toml: self.confined_exists("deny.toml"),
            has_wincheck_script: self.confined_exists("wincheck.sh")
                || self.confined_exists("scripts/wincheck.sh"),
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

    /// Opens `cache.db` strictly read-only once and extracts symbols + cross-file callers for each
    /// target path under `deadline`. Never creates, rebuilds, or mutates `cache.db`.
    #[must_use]
    pub fn collect_cache_blast(
        &self,
        targets: &[(String, Option<&LiveFileBlastInfo>)],
        deadline: Instant,
    ) -> (Vec<CacheFileBlast>, bool) {
        let opened = WorktreeCache::open_existing(
            &self.cache_db_path,
            &self.project_id,
            &self.root_id,
            true,
        );
        let cache = match opened {
            Ok(CacheOpenResult::Ready(c)) => c,
            Ok(CacheOpenResult::Busy) => {
                return (
                    targets
                        .iter()
                        .map(|_| empty_cache_blast(ImpactCacheStatus::Stale))
                        .collect(),
                    true,
                );
            }
            Ok(CacheOpenResult::NeedsRebuild | CacheOpenResult::Unreadable(_)) | Err(_) => {
                return (
                    targets
                        .iter()
                        .map(|_| empty_cache_blast(ImpactCacheStatus::Missing))
                        .collect(),
                    false,
                );
            }
        };

        let mut call_cache: BTreeMap<String, Vec<CachedSymbolRow>> = BTreeMap::new();
        let mut out = Vec::with_capacity(targets.len());
        let mut incomplete = false;

        for (_, info) in targets {
            let (entry, hit_deadline) =
                collect_one_file_blast(&cache, *info, &mut call_cache, deadline);
            incomplete |= hit_deadline;
            out.push(entry);
        }
        (out, incomplete)
    }

    /// Spawns one bounded read-only `git log -n 200 --no-renames --full-diff --format=%x1e --name-only`
    /// process covering all confined target paths. Returns `None` outside a git repo or on spawn failure.
    #[must_use]
    pub fn start_co_changed(&self, paths: &[String]) -> Option<GitCoChangeHandle> {
        if self.git.git_dir.is_none() || paths.is_empty() {
            return None;
        }
        let mut child = Command::new("git")
            .arg("-C")
            .arg(self.root.path())
            .arg("--no-pager")
            .args([
                "log",
                "-n",
                "200",
                "--no-renames",
                "--full-diff",
                "--format=%x1e",
                "--name-only",
                "--",
            ])
            .args(paths)
            .env("GIT_OPTIONAL_LOCKS", "0")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
        let stdout = child.stdout.take()?;
        let (tx, rx) = mpsc::sync_channel(1);
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = stdout.take(MAX_GIT_LOG_BYTES).read_to_end(&mut buf);
            let _ = tx.send(buf);
        });
        Some(GitCoChangeHandle { child, rx })
    }
}

fn collect_one_file_blast(
    cache: &WorktreeCache,
    info: Option<&LiveFileBlastInfo>,
    call_cache: &mut BTreeMap<String, Vec<CachedSymbolRow>>,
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
        Ok(None) | Err(_) => return (empty_cache_blast(ImpactCacheStatus::Stale), false),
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
    let (raw_callers, hit_deadline) = fetch_raw_callers(cache, &query_names, call_cache, deadline);
    let callers = rank_blast_callers(&live.path_key, raw_callers);
    (
        CacheFileBlast {
            cache_status: ImpactCacheStatus::Fresh,
            symbols,
            callers,
        },
        hit_deadline,
    )
}

fn fetch_raw_callers(
    cache: &WorktreeCache,
    query_names: &[String],
    call_cache: &mut BTreeMap<String, Vec<CachedSymbolRow>>,
    deadline: Instant,
) -> (Vec<RawCaller>, bool) {
    let mut raw_callers = Vec::new();
    for sym_name in query_names {
        if Instant::now() >= deadline {
            return (raw_callers, true);
        }
        let sites = call_cache.entry(sym_name.clone()).or_insert_with(|| {
            cache
                .graph_call_sites(sym_name, CALLERS_PER_SYMBOL_FETCH)
                .unwrap_or_default()
        });
        raw_callers.extend(sites.iter().map(|site| RawCaller {
            path: site.path_key.clone(),
            symbol: site.name.clone(),
            enclosing_symbol: site.enclosing_symbol.clone(),
            line: site.first_line,
        }));
    }
    (raw_callers, false)
}

fn empty_cache_blast(status: ImpactCacheStatus) -> CacheFileBlast {
    CacheFileBlast {
        cache_status: status,
        symbols: Vec::new(),
        callers: Vec::new(),
    }
}

/// Returns an empty `coChanged` entry per requested target path.
#[must_use]
pub fn empty_co_changed(target_paths: &[String]) -> BTreeMap<String, Vec<ImpactCoChange>> {
    target_paths
        .iter()
        .map(|p| (p.clone(), Vec::new()))
        .collect()
}
