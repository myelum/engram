//! Bounded dirty/untracked file discovery with persisted wrap-around watermark,
//! pre-descent directory pruning, pre-read byte reservation, and exhaustive paged `index`
//! enumeration (`ARCHITECTURE.md:150`).

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::time::{Duration, Instant};

use ignore::WalkBuilder;

use crate::contract::{DomainError, SkippedCounts};
use crate::source::git::{
    GitWorktreeInfo, compute_worktree_baseline, read_git_index_hints_for_git,
};
pub use crate::source::indexing::can_stat_skip_bulk_file;
use crate::source::parser::{PARSER_VERSION, extract_symbols};
use crate::source::paths::{
    EXCLUDED_DIRS, FileSkipReason, RepoIgnoreCache, RootHandle, SourceLanguage, VerifiedFileRead,
    is_excluded_relative_path, language_for_path, metadata_mtime_ns, read_confined_file,
};
use crate::store::cache::{CachedFileRow, CachedSymbolRow, WorktreeCache};

/// Maximum time reserved for pre-FTS dirty discovery inside the 50 ms service deadline.
pub const DISCOVERY_TIME_RESERVE: Duration = Duration::from_millis(10);
/// Maximum filesystem metadata probes per bounded discovery pass.
pub const MAX_DISCOVERY_PROBES: usize = 64;
/// Maximum changed files hashed/parsed/published per bounded discovery pass.
pub const MAX_DISCOVERY_CHANGED_FILES: usize = 4;
/// Maximum raw input bytes reserved/parsed per bounded discovery pass (256 KiB).
pub const MAX_DISCOVERY_INPUT_BYTES: u64 = 256 * 1024;

/// Summary of one bounded pre-FTS discovery pass.
#[derive(Debug, Default)]
pub struct DiscoveryReport {
    pub exhausted: bool,
    pub published_any: bool,
}

/// Runs one bounded pre-FTS discovery pass within `DISCOVERY_TIME_RESERVE`, persisting a
/// wrap-around watermark across tracked and untracked passes (`ARCHITECTURE.md:150`).
pub fn run_bounded_discovery(
    root: &RootHandle,
    git: &GitWorktreeInfo,
    cache: &mut WorktreeCache,
    now_secs: i64,
    skipped: &mut SkippedCounts,
) -> Result<DiscoveryReport, DomainError> {
    let start = Instant::now();
    let meta = cache.read_meta()?;
    let baseline = compute_worktree_baseline(root.path(), git);
    let (mut phase, mut cursor) = if meta.baseline_id != baseline {
        ("tracked".to_owned(), String::new())
    } else {
        (meta.discovery_phase, meta.discovery_cursor)
    };

    let mut report = DiscoveryReport::default();
    let mut state = DiscoveryState {
        start,
        probes: 0,
        changed_files: 0,
        reserved_bytes: 0,
        last_examined: cursor.clone(),
        wrapped: true,
    };

    if phase == "tracked"
        && let Some(hints) = read_git_index_hints_for_git(root.path(), git)
    {
        scan_tracked_hints(
            root,
            git,
            cache,
            hints,
            &cursor,
            now_secs,
            &mut state,
            &mut report,
            skipped,
        )?;
    } else {
        let tracked: BTreeSet<String> = if phase == "untracked" {
            read_git_index_hints_for_git(root.path(), git)
                .map(|m| m.into_keys().collect())
                .unwrap_or_default()
        } else {
            BTreeSet::new()
        };
        scan_walked_files(
            root,
            git,
            cache,
            &tracked,
            &cursor,
            now_secs,
            &mut state,
            &mut report,
            skipped,
        )?;
    }

    if state.wrapped {
        phase = if phase == "tracked" {
            "untracked".to_owned()
        } else {
            "tracked".to_owned()
        };
        cursor.clear();
    } else {
        cursor = state.last_examined;
    }
    let _ = cache.update_discovery_watermark(&phase, &cursor, &baseline)?;
    Ok(report)
}

struct DiscoveryState {
    start: Instant,
    probes: usize,
    changed_files: usize,
    reserved_bytes: u64,
    last_examined: String,
    wrapped: bool,
}

impl DiscoveryState {
    fn at_limit(&self) -> bool {
        self.start.elapsed() >= DISCOVERY_TIME_RESERVE
            || self.probes >= MAX_DISCOVERY_PROBES
            || self.changed_files >= MAX_DISCOVERY_CHANGED_FILES
            || self.reserved_bytes >= MAX_DISCOVERY_INPUT_BYTES
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "bounded discovery loop over git index entries shares budget and watermark state"
)]
fn scan_tracked_hints(
    root: &RootHandle,
    git: &GitWorktreeInfo,
    cache: &mut WorktreeCache,
    hints: BTreeMap<String, crate::source::git::TrackedIndexHint>,
    cursor: &str,
    now_secs: i64,
    st: &mut DiscoveryState,
    report: &mut DiscoveryReport,
    skipped: &mut SkippedCounts,
) -> Result<(), DomainError> {
    for (rel_path, hint) in hints {
        if !cursor.is_empty() && rel_path.as_str() <= cursor {
            continue;
        }
        if !visit_discovery_candidate(
            root,
            git,
            cache,
            &rel_path,
            Some(hint.index_oid.as_str()),
            now_secs,
            st,
            report,
            skipped,
        )? {
            break;
        }
    }
    Ok(())
}

#[expect(
    clippy::too_many_arguments,
    reason = "streamed directory walk shares discovery budget and watermark state"
)]
fn scan_walked_files(
    root: &RootHandle,
    git: &GitWorktreeInfo,
    cache: &mut WorktreeCache,
    skip_tracked: &BTreeSet<String>,
    cursor: &str,
    now_secs: i64,
    st: &mut DiscoveryState,
    report: &mut DiscoveryReport,
    skipped: &mut SkippedCounts,
) -> Result<(), DomainError> {
    let walker = build_pruned_walker(root.path(), git.common_dir.as_deref());
    for entry in walker.build().flatten() {
        if st.start.elapsed() >= DISCOVERY_TIME_RESERVE {
            report.exhausted = true;
            st.wrapped = false;
            skipped.discovery_limit += 1;
            break;
        }
        let Some(ft) = entry.file_type() else {
            continue;
        };
        if !ft.is_file() {
            continue;
        }
        let Ok(rel) = entry.path().strip_prefix(root.path()) else {
            continue;
        };
        let Some(rel_str) = rel.to_str() else {
            skipped.non_utf8 += 1;
            continue;
        };
        let normalized = rel_str.replace('\\', "/");
        if language_for_path(&normalized).is_none()
            || is_excluded_relative_path(&normalized)
            || skip_tracked.contains(&normalized)
        {
            continue;
        }
        if !cursor.is_empty() && normalized.as_str() <= cursor {
            continue;
        }
        if !visit_discovery_candidate(
            root,
            git,
            cache,
            &normalized,
            None,
            now_secs,
            st,
            report,
            skipped,
        )? {
            break;
        }
    }
    Ok(())
}

#[expect(
    clippy::too_many_arguments,
    reason = "single candidate probe and byte-reserved refresh inside bounded discovery"
)]
fn visit_discovery_candidate(
    root: &RootHandle,
    git: &GitWorktreeInfo,
    cache: &mut WorktreeCache,
    rel_path: &str,
    index_oid: Option<&str>,
    now_secs: i64,
    st: &mut DiscoveryState,
    report: &mut DiscoveryReport,
    skipped: &mut SkippedCounts,
) -> Result<bool, DomainError> {
    if st.at_limit() {
        report.exhausted = true;
        st.wrapped = false;
        skipped.discovery_limit += 1;
        return Ok(false);
    }
    st.probes += 1;

    let Some(size_if_dirty) = probe_dirty_size(root, cache, rel_path, index_oid)? else {
        st.last_examined = rel_path.to_owned();
        return Ok(true);
    };

    // Skip an individually over-budget file AND advance the watermark so one large dirty file
    // cannot stall opportunistic discovery indefinitely.
    if size_if_dirty > MAX_DISCOVERY_INPUT_BYTES {
        if size_if_dirty > crate::source::paths::MAX_SOURCE_FILE_BYTES {
            skipped.too_large += 1;
        } else {
            skipped.discovery_limit += 1;
        }
        st.last_examined = rel_path.to_owned();
        return Ok(true);
    }
    // Reserve input bytes BEFORE reading/parsing so discovery never exceeds 256 KiB.
    if st.reserved_bytes.saturating_add(size_if_dirty) > MAX_DISCOVERY_INPUT_BYTES {
        report.exhausted = true;
        st.wrapped = false;
        skipped.discovery_limit += 1;
        return Ok(false);
    }
    st.reserved_bytes = st.reserved_bytes.saturating_add(size_if_dirty);
    st.last_examined = rel_path.to_owned();

    match refresh_single_file(
        root,
        git,
        cache,
        RefreshTarget {
            rel_path,
            index_oid,
            now_secs,
        },
        skipped,
    )? {
        RefreshOutcome::Published(_) | RefreshOutcome::Removed => {
            st.changed_files += 1;
            report.published_any = true;
        }
        RefreshOutcome::Skipped | RefreshOutcome::Unchanged => {}
    }
    Ok(true)
}

/// Enumerates all eligible source files in a worktree in deterministic binary UTF-8 path order,
/// respecting `.gitignore` and non-overridable exclusions (`ARCHITECTURE.md:150, 176`).
#[must_use]
pub fn enumerate_eligible_files(
    root: &RootHandle,
    git: &GitWorktreeInfo,
) -> Vec<(String, Option<String>)> {
    let mut ignore_cache = RepoIgnoreCache::new(root.path(), git.common_dir.as_deref());
    enumerate_eligible_files_with_cache(root, git, &mut ignore_cache)
}

/// Enumerates all eligible source files using a caller-owned per-operation `RepoIgnoreCache`
/// so `.gitignore` / `.git/info/exclude` files are parsed at most once across enumeration and
/// subsequent indexing reads.
#[must_use]
pub fn enumerate_eligible_files_with_cache(
    root: &RootHandle,
    git: &GitWorktreeInfo,
    ignore_cache: &mut RepoIgnoreCache,
) -> Vec<(String, Option<String>)> {
    let mut merged: BTreeMap<String, Option<String>> = BTreeMap::new();
    if let Some(hints) = read_git_index_hints_for_git(root.path(), git) {
        for (path, hint) in hints {
            if !ignore_cache.is_ignored(&path) {
                merged.insert(path, Some(hint.index_oid));
            }
        }
    }
    for rel in walk_worktree_files(root.path(), git.common_dir.as_deref()) {
        if !merged.contains_key(&rel) && !ignore_cache.is_ignored(&rel) {
            merged.insert(rel, None);
        }
    }
    merged.into_iter().collect()
}

fn build_pruned_walker(
    root: &std::path::Path,
    git_common_dir: Option<&std::path::Path>,
) -> WalkBuilder {
    let mut walker = WalkBuilder::new(root);
    walker
        .hidden(false)
        .follow_links(false)
        .parents(false)
        .require_git(false)
        .git_ignore(true)
        .git_global(false)
        .git_exclude(true)
        .sort_by_file_name(|a, b| a.as_encoded_bytes().cmp(b.as_encoded_bytes()))
        .filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            if entry.file_type().is_some_and(|ft| ft.is_dir())
                && let Some(name) = entry.file_name().to_str()
                && EXCLUDED_DIRS.contains(&name)
            {
                return false;
            }
            true
        });
    if let Some(common) = git_common_dir {
        let exclude = common.join("info").join("exclude");
        if let Ok(meta) = fs::symlink_metadata(&exclude)
            && !meta.file_type().is_symlink()
            && meta.is_file()
        {
            walker.add_ignore(&exclude);
        }
    }
    walker
}

fn walk_worktree_files(
    root: &std::path::Path,
    git_common_dir: Option<&std::path::Path>,
) -> Vec<String> {
    let walker = build_pruned_walker(root, git_common_dir);
    let mut paths = Vec::new();
    for entry in walker.build().flatten() {
        let Some(ft) = entry.file_type() else {
            continue;
        };
        if !ft.is_file() {
            continue;
        }
        let Ok(rel) = entry.path().strip_prefix(root) else {
            continue;
        };
        let Some(rel_str) = rel.to_str() else {
            continue;
        };
        let normalized = rel_str.replace('\\', "/");
        if language_for_path(&normalized).is_none() || is_excluded_relative_path(&normalized) {
            continue;
        }
        paths.push(normalized);
    }
    paths.sort_by(|a, b| a.as_bytes().cmp(b.as_bytes()));
    paths
}

/// Probes whether `rel_path` needs refresh; returns `Some(estimated_bytes)` if dirty/deleted, else `None`.
fn probe_dirty_size(
    root: &RootHandle,
    cache: &WorktreeCache,
    rel_path: &str,
    index_oid: Option<&str>,
) -> Result<Option<u64>, DomainError> {
    let cached = cache.get_file(rel_path)?;
    let full = root.path().join(rel_path);
    let Ok(meta) = fs::symlink_metadata(&full) else {
        return Ok(cached.is_some().then_some(0));
    };
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Ok(cached.is_some().then_some(0));
    }
    let Some(row) = cached else {
        return Ok(Some(meta.len()));
    };
    if row.parser_version != PARSER_VERSION || row.index_oid.as_deref() != index_oid {
        return Ok(Some(meta.len()));
    }
    let mtime = metadata_mtime_ns(&meta);
    let size = i64::try_from(meta.len()).unwrap_or(i64::MAX);
    if row.size != size || row.mtime_ns != mtime {
        Ok(Some(meta.len()))
    } else {
        Ok(None)
    }
}

/// Outcome of refreshing one source file into `cache.db`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RefreshOutcome {
    Published(u64),
    Unchanged,
    Removed,
    Skipped,
}

/// Target descriptor for refreshing one source file into `cache.db`.
pub struct RefreshTarget<'a> {
    pub rel_path: &'a str,
    pub index_oid: Option<&'a str>,
    pub now_secs: i64,
}

/// Captures `expected_file_gen` BEFORE reading live bytes, enforces uniform ignore + confinement,
/// hashes, parses outside lock, and publishes fenced against `expected_file_gen`.
pub fn refresh_single_file(
    root: &RootHandle,
    git: &GitWorktreeInfo,
    cache: &mut WorktreeCache,
    target: RefreshTarget<'_>,
    skipped: &mut SkippedCounts,
) -> Result<RefreshOutcome, DomainError> {
    let Some(lang) = language_for_path(target.rel_path) else {
        return Ok(RefreshOutcome::Skipped);
    };
    let policy = Some(git.common_dir.as_deref());
    // Resolve exact OS directory-entry spelling BEFORE capturing the pre-IO `file_gen` fence!
    let resolved_key =
        match crate::source::paths::resolve_confined_spelling(root, target.rel_path, policy) {
            Ok(k) => k,
            Err(FileSkipReason::Missing) => {
                if let Some(ex) = cache.get_file(target.rel_path)? {
                    let _ = cache.remove_file_fenced(target.rel_path, ex.file_gen)?;
                    return Ok(RefreshOutcome::Removed);
                }
                return Ok(RefreshOutcome::Skipped);
            }
            Err(reason) => {
                reason.record(skipped);
                if let Some(ex) = cache.get_file(target.rel_path)? {
                    let _ = cache.remove_file_fenced(target.rel_path, ex.file_gen)?;
                }
                return Ok(RefreshOutcome::Skipped);
            }
        };

    let existing = cache.get_file(&resolved_key)?;
    let expected_gen = existing.as_ref().map(|r| r.file_gen);

    let read = match read_confined_file(root, &resolved_key, true, policy) {
        Ok(r) => r,
        Err(FileSkipReason::Missing) => {
            if let Some(fg) = expected_gen {
                let _ = cache.remove_file_fenced(&resolved_key, fg)?;
                return Ok(RefreshOutcome::Removed);
            }
            return Ok(RefreshOutcome::Skipped);
        }
        Err(reason) => {
            reason.record(skipped);
            if let Some(fg) = expected_gen {
                let _ = cache.remove_file_fenced(&resolved_key, fg)?;
            }
            return Ok(RefreshOutcome::Skipped);
        }
    };
    if read.path_key != resolved_key {
        skipped.busy += 1;
        return Ok(RefreshOutcome::Skipped);
    }

    let blob_id = crate::source::git::hash_working_blob(git.blob_alg, &read.bytes);
    if is_cached_row_unchanged(existing.as_ref(), &read, &blob_id, target.index_oid) {
        return Ok(RefreshOutcome::Unchanged);
    }
    publish_verified_read(
        PublishFileInput {
            read: &read,
            blob_id: &blob_id,
            lang,
            index_oid: target.index_oid,
            expected_file_gen: expected_gen,
            now_secs: target.now_secs,
        },
        cache,
        skipped,
    )
}

/// Verified file payload ready for fenced cache publication using pre-IO `expected_file_gen`.
pub struct PublishFileInput<'a> {
    pub read: &'a VerifiedFileRead,
    pub blob_id: &'a str,
    pub lang: SourceLanguage,
    pub index_oid: Option<&'a str>,
    pub expected_file_gen: Option<u64>,
    pub now_secs: i64,
}

/// Parses and publishes an already-read, verified file into `cache.db`, fenced against the
/// `expected_file_gen` observed BEFORE reading live source bytes (`ARCHITECTURE.md:159`).
pub fn publish_verified_read(
    input: PublishFileInput<'_>,
    cache: &mut WorktreeCache,
    skipped: &mut SkippedCounts,
) -> Result<RefreshOutcome, DomainError> {
    let Ok(text) = std::str::from_utf8(&input.read.bytes) else {
        skipped.non_utf8 += 1;
        return Ok(RefreshOutcome::Skipped);
    };
    let extracted = match extract_symbols(input.lang, text) {
        Ok(s) => s,
        Err(reason) => {
            reason.record(skipped);
            if let Some(fg) = input.expected_file_gen {
                let _ = cache.remove_file_fenced(&input.read.path_key, fg)?;
            }
            return Ok(RefreshOutcome::Skipped);
        }
    };
    let (file_row, symbols) = build_cached_rows(
        input.read,
        input.blob_id,
        input.index_oid,
        input.expected_file_gen,
        input.now_secs,
        extracted,
    );
    match cache.publish_file_symbols(input.expected_file_gen, &file_row, &symbols)? {
        Some(_) => Ok(RefreshOutcome::Published(input.read.size)),
        None => {
            skipped.busy += 1;
            Ok(RefreshOutcome::Skipped)
        }
    }
}

pub(crate) fn is_cached_row_unchanged(
    existing: Option<&CachedFileRow>,
    read: &VerifiedFileRead,
    blob_id: &str,
    index_oid: Option<&str>,
) -> bool {
    let Some(row) = existing else {
        return false;
    };
    row.blob_id == blob_id
        && row.parser_version == PARSER_VERSION
        && row.handle_identity == read.handle_identity
        && row.size == i64::try_from(read.size).unwrap_or(i64::MAX)
        && row.mtime_ns == read.mtime_ns
        && row.index_oid.as_deref() == index_oid
}

pub(crate) fn build_cached_rows(
    read: &VerifiedFileRead,
    blob_id: &str,
    index_oid: Option<&str>,
    expected_gen: Option<u64>,
    now_secs: i64,
    extracted: Vec<crate::source::parser::ExtractedSymbol>,
) -> (CachedFileRow, Vec<CachedSymbolRow>) {
    let mut payload_bytes: i64 = 0;
    let symbols: Vec<CachedSymbolRow> = extracted
        .into_iter()
        .map(|s| {
            payload_bytes += if s.is_call {
                (s.name.len() + 24) as i64
            } else {
                (s.name.len() + s.signature.len() + 64) as i64
            };
            CachedSymbolRow {
                rowid: 0,
                path_key: read.path_key.clone(),
                blob_id: blob_id.to_owned(),
                parser_version: PARSER_VERSION,
                kind: s.kind,
                is_call: s.is_call,
                name: s.name,
                enclosing_symbol: s.enclosing_symbol,
                signature: s.signature,
                first_line: s.first_line,
                last_line: s.last_line,
                ordinal: s.ordinal,
            }
        })
        .collect();
    let file_row = CachedFileRow {
        path_key: read.path_key.clone(),
        display_path: read.path_key.clone(),
        handle_identity: read.handle_identity.clone(),
        size: i64::try_from(read.size).unwrap_or(i64::MAX),
        mtime_ns: read.mtime_ns,
        index_oid: index_oid.map(str::to_owned),
        blob_id: blob_id.to_owned(),
        parser_version: PARSER_VERSION,
        state: "ok".to_owned(),
        file_gen: expected_gen.unwrap_or(0),
        indexed_at: now_secs,
        payload_bytes,
    };
    (file_row, symbols)
}
