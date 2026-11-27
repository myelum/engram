//! Bounded dirty/untracked file discovery with persisted wrap-around watermark
//! and exhaustive paged `index` enumeration (`ARCHITECTURE.md:150`).

use std::collections::BTreeSet;
use std::fs;
use std::path::Path;
use std::time::{Duration, Instant};

use ignore::WalkBuilder;

use crate::contract::{DomainError, SkippedCounts};
use crate::source::git::{GitWorktreeInfo, compute_worktree_baseline, read_git_index_hints};
use crate::source::parser::{PARSER_VERSION, extract_symbols};
use crate::source::paths::{
    FileSkipReason, is_excluded_relative_path, language_for_path, metadata_mtime_ns,
    read_confined_file,
};
use crate::store::cache::{CachedFileRow, CachedSymbolRow, WorktreeCache};

/// Maximum time reserved for pre-FTS dirty discovery inside the 50 ms service deadline.
pub const DISCOVERY_TIME_RESERVE: Duration = Duration::from_millis(10);
/// Maximum filesystem metadata probes per bounded discovery pass.
pub const MAX_DISCOVERY_PROBES: usize = 64;
/// Maximum changed files hashed/parsed/published per bounded discovery pass.
pub const MAX_DISCOVERY_CHANGED_FILES: usize = 4;
/// Maximum raw input bytes parsed per bounded discovery pass (256 KiB).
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
    root: &Path,
    git: &GitWorktreeInfo,
    cache: &mut WorktreeCache,
    now_secs: i64,
    skipped: &mut SkippedCounts,
) -> Result<DiscoveryReport, DomainError> {
    let start = Instant::now();
    let meta = cache.read_meta()?;
    let baseline = compute_worktree_baseline(root, git);
    let (mut phase, mut cursor) = if meta.baseline_id != baseline {
        ("tracked".to_owned(), String::new())
    } else {
        (meta.discovery_phase, meta.discovery_cursor)
    };

    let mut report = DiscoveryReport::default();
    let candidates = collect_discovery_candidates(root, git, &phase);

    let mut probes = 0usize;
    let mut changed_files = 0usize;
    let mut parsed_bytes = 0u64;
    let mut last_examined = cursor.clone();
    let mut wrapped = true;

    for (rel_path, index_oid) in candidates {
        if !cursor.is_empty() && rel_path.as_str() <= cursor.as_str() {
            continue;
        }
        if start.elapsed() >= DISCOVERY_TIME_RESERVE
            || probes >= MAX_DISCOVERY_PROBES
            || changed_files >= MAX_DISCOVERY_CHANGED_FILES
            || parsed_bytes >= MAX_DISCOVERY_INPUT_BYTES
        {
            report.exhausted = true;
            wrapped = false;
            skipped.discovery_limit += 1;
            break;
        }

        probes += 1;
        last_examined = rel_path.clone();

        let needs_refresh = probe_needs_refresh(root, cache, &rel_path, index_oid.as_deref())?;
        if !needs_refresh {
            continue;
        }

        match refresh_single_file(
            root,
            git,
            cache,
            RefreshTarget {
                rel_path: &rel_path,
                index_oid: index_oid.as_deref(),
                now_secs,
            },
            skipped,
        )? {
            RefreshOutcome::Published(bytes) => {
                changed_files += 1;
                parsed_bytes += bytes;
                report.published_any = true;
            }
            RefreshOutcome::Removed => {
                changed_files += 1;
                report.published_any = true;
            }
            RefreshOutcome::Skipped | RefreshOutcome::Unchanged => {}
        }
    }

    if wrapped {
        phase = if phase == "tracked" {
            "untracked".to_owned()
        } else {
            "tracked".to_owned()
        };
        cursor.clear();
    } else {
        cursor = last_examined;
    }
    let _ = cache.update_discovery_watermark(&phase, &cursor, &baseline)?;
    Ok(report)
}

/// Enumerates all eligible source files in a worktree in deterministic binary UTF-8 path order,
/// respecting `.gitignore` and non-overridable exclusions (`ARCHITECTURE.md:150, 176`).
#[must_use]
pub fn enumerate_eligible_files(
    root: &Path,
    git: &GitWorktreeInfo,
) -> Vec<(String, Option<String>)> {
    let mut merged: std::collections::BTreeMap<String, Option<String>> =
        std::collections::BTreeMap::new();
    if let Some(hints) = read_git_index_hints(root) {
        for (path, hint) in hints {
            merged.insert(path, Some(hint.index_oid));
        }
    }
    for rel in walk_worktree_files(root) {
        merged.entry(rel).or_insert(None);
    }
    let _ = git;
    merged.into_iter().collect()
}

fn collect_discovery_candidates(
    root: &Path,
    git: &GitWorktreeInfo,
    phase: &str,
) -> Vec<(String, Option<String>)> {
    if phase == "tracked"
        && let Some(hints) = read_git_index_hints(root)
    {
        return hints
            .into_iter()
            .map(|(p, h)| (p, Some(h.index_oid)))
            .collect();
    }
    let tracked: BTreeSet<String> = read_git_index_hints(root)
        .map(|m| m.into_keys().collect())
        .unwrap_or_default();
    let mut out = Vec::new();
    for rel in walk_worktree_files(root) {
        if phase == "untracked" && tracked.contains(&rel) {
            continue;
        }
        out.push((rel, None));
    }
    let _ = git;
    out
}

fn walk_worktree_files(root: &Path) -> Vec<String> {
    let mut walker = WalkBuilder::new(root);
    walker
        .hidden(false)
        .follow_links(false)
        .git_ignore(true)
        .git_global(true)
        .git_exclude(true)
        .sort_by_file_name(|a, b| a.as_encoded_bytes().cmp(b.as_encoded_bytes()));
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

fn probe_needs_refresh(
    root: &Path,
    cache: &WorktreeCache,
    rel_path: &str,
    index_oid: Option<&str>,
) -> Result<bool, DomainError> {
    let cached = cache.get_file(rel_path)?;
    let full = root.join(rel_path);
    let Ok(meta) = fs::symlink_metadata(&full) else {
        return Ok(cached.is_some());
    };
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Ok(cached.is_some());
    }
    let Some(row) = cached else {
        return Ok(true);
    };
    if row.parser_version != PARSER_VERSION {
        return Ok(true);
    }
    if row.index_oid.as_deref() != index_oid {
        return Ok(true);
    }
    let mtime = metadata_mtime_ns(&meta);
    let size = i64::try_from(meta.len()).unwrap_or(i64::MAX);
    Ok(row.size != size || row.mtime_ns != mtime)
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

/// Reads, hashes, parses (outside lock), and publishes one source file atomically into `cache.db`.
pub fn refresh_single_file(
    root: &Path,
    git: &GitWorktreeInfo,
    cache: &mut WorktreeCache,
    target: RefreshTarget<'_>,
    skipped: &mut SkippedCounts,
) -> Result<RefreshOutcome, DomainError> {
    let Some(lang) = language_for_path(target.rel_path) else {
        return Ok(RefreshOutcome::Skipped);
    };
    let existing = cache.get_file(target.rel_path)?;
    let expected_gen = existing.as_ref().map(|r| r.file_gen);

    let read = match read_confined_file(root, target.rel_path, true) {
        Ok(r) => r,
        Err(FileSkipReason::Missing) => {
            if existing.is_some() {
                let _ = cache.remove_file(target.rel_path)?;
                return Ok(RefreshOutcome::Removed);
            }
            return Ok(RefreshOutcome::Skipped);
        }
        Err(reason) => {
            reason.record(skipped);
            if existing.is_some() {
                let _ = cache.remove_file(target.rel_path)?;
            }
            return Ok(RefreshOutcome::Skipped);
        }
    };

    let blob_id = crate::source::git::hash_working_blob(git.blob_alg, &read.bytes);
    if is_cached_row_unchanged(existing.as_ref(), &read, &blob_id, target.index_oid) {
        return Ok(RefreshOutcome::Unchanged);
    }
    let Ok(text) = std::str::from_utf8(&read.bytes) else {
        skipped.non_utf8 += 1;
        return Ok(RefreshOutcome::Skipped);
    };
    let extracted = match extract_symbols(lang, text) {
        Ok(s) => s,
        Err(reason) => {
            reason.record(skipped);
            if existing.is_some() {
                let _ = cache.remove_file(&read.path_key)?;
            }
            return Ok(RefreshOutcome::Skipped);
        }
    };

    let (file_row, symbols) = build_cached_rows(
        &read,
        &blob_id,
        target.index_oid,
        expected_gen,
        target.now_secs,
        extracted,
    );
    match cache.publish_file_symbols(expected_gen, &file_row, &symbols)? {
        Some(_) => Ok(RefreshOutcome::Published(read.size)),
        None => {
            skipped.busy += 1;
            Ok(RefreshOutcome::Skipped)
        }
    }
}

/// Verified file payload ready for cache publication without a duplicate filesystem read.
pub struct PublishFileInput<'a> {
    pub read: &'a crate::source::paths::VerifiedFileRead,
    pub blob_id: &'a str,
    pub lang: crate::source::paths::SourceLanguage,
    pub index_oid: Option<&'a str>,
    pub now_secs: i64,
}

/// Parses and publishes an already-read, verified file into `cache.db` (zero double filesystem read).
pub fn publish_verified_read(
    input: PublishFileInput<'_>,
    cache: &mut WorktreeCache,
    skipped: &mut SkippedCounts,
) -> Result<RefreshOutcome, DomainError> {
    let existing = cache.get_file(&input.read.path_key)?;
    let expected_gen = existing.as_ref().map(|r| r.file_gen);
    if is_cached_row_unchanged(
        existing.as_ref(),
        input.read,
        input.blob_id,
        input.index_oid,
    ) {
        return Ok(RefreshOutcome::Unchanged);
    }
    let Ok(text) = std::str::from_utf8(&input.read.bytes) else {
        skipped.non_utf8 += 1;
        return Ok(RefreshOutcome::Skipped);
    };
    let extracted = match extract_symbols(input.lang, text) {
        Ok(s) => s,
        Err(reason) => {
            reason.record(skipped);
            if existing.is_some() {
                let _ = cache.remove_file(&input.read.path_key)?;
            }
            return Ok(RefreshOutcome::Skipped);
        }
    };
    let (file_row, symbols) = build_cached_rows(
        input.read,
        input.blob_id,
        input.index_oid,
        expected_gen,
        input.now_secs,
        extracted,
    );
    match cache.publish_file_symbols(expected_gen, &file_row, &symbols)? {
        Some(_) => Ok(RefreshOutcome::Published(input.read.size)),
        None => {
            skipped.busy += 1;
            Ok(RefreshOutcome::Skipped)
        }
    }
}

fn is_cached_row_unchanged(
    existing: Option<&CachedFileRow>,
    read: &crate::source::paths::VerifiedFileRead,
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

fn build_cached_rows(
    read: &crate::source::paths::VerifiedFileRead,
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
            payload_bytes += (s.name.len() + s.signature.len() + 64) as i64;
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
