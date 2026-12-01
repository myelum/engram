//! AW9b: dirty-tree state from the gix index vs worktree and HEAD tree. Compares each tracked
//! entry's stat (hashing only on mismatch), adds staged-only changes (HEAD vs index), and lists
//! non-ignored untracked files. Entry walks and the new-path list are capped; an unreadable index
//! is an io_error, never a clean skip.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;

use gix::bstr::ByteSlice;
use gix::index::entry::{Flags, Stage};

use crate::contract::{DomainError, ErrorCode, validate_relative_path};
use crate::source::SourceEngine;
use crate::source::discovery::MAX_DISCOVERY_INPUT_BYTES;
use crate::source::git::{BlobHashAlg, hash_working_blob};
use crate::source::paths::{is_excluded_relative_path, metadata_mtime_ns};
use crate::source::walk::build_pruned_walker;

/// Maximum untracked paths reported before [`DirtyState::truncated`] is set.
pub const MAX_UNTRACKED: usize = 20;
/// Maximum index / HEAD-tree / worktree-walk entries examined before reporting `truncated`.
const MAX_DIRTY_ENTRIES: usize = 100_000;

/// Worktree dirty state relative to the Git index and HEAD (AW9b). `modified` / `deleted` are
/// tracked paths (staged or unstaged), `untracked` holds new paths (staged-new or worktree-untracked)
/// capped at [`MAX_UNTRACKED`]; ignored and excluded paths are never listed.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DirtyState {
    /// Current branch short name, or `None` on detached HEAD / outside Git.
    pub branch: Option<String>,
    /// Current HEAD commit lowercase hex, or `None` on unborn HEAD / outside Git.
    pub head: Option<String>,
    /// Paths whose working bytes differ from the index, or whose staged blob differs from HEAD.
    pub modified: Vec<String>,
    /// Paths missing from the worktree, or staged for deletion (in HEAD, gone from index and disk).
    pub deleted: Vec<String>,
    /// New paths absent from HEAD: staged-new or non-ignored worktree files (≤ [`MAX_UNTRACKED`]).
    pub untracked: Vec<String>,
    /// True when more entries/paths exist than were kept; a truncated state is never clean.
    pub truncated: bool,
}

impl DirtyState {
    /// True only when nothing is modified, deleted or untracked and nothing was truncated.
    #[must_use]
    pub fn is_clean(&self) -> bool {
        !self.truncated
            && self.modified.is_empty()
            && self.deleted.is_empty()
            && self.untracked.is_empty()
    }

    /// Modified, then deleted, then untracked paths, capped at `cap` (the sets are disjoint).
    #[must_use]
    pub fn touched_files(&self, cap: usize) -> Vec<String> {
        let mut out = Vec::new();
        for path in self
            .modified
            .iter()
            .chain(&self.deleted)
            .chain(&self.untracked)
        {
            if out.len() >= cap {
                break;
            }
            out.push(path.clone());
        }
        out
    }
}

impl SourceEngine {
    /// Computes the dirty state of the bound worktree against its Git index and HEAD tree. Staged
    /// modifications/deletions/new files count even when the worktree matches the index; skip-worktree
    /// and sparse entries are ignored. An unreadable index is an `io_error`; outside Git every
    /// non-ignored file is untracked. Ignored, excluded and nested-repo paths never list.
    pub fn dirty_state(&self) -> Result<DirtyState, DomainError> {
        let root = self.root.path();
        let common = self.git.common_dir.as_deref();
        let Ok(repo) = gix::open(root) else {
            let (untracked, truncated) = collect_untracked(
                root,
                common,
                &BTreeSet::new(),
                Vec::new(),
                MAX_DIRTY_ENTRIES,
            );
            return Ok(DirtyState {
                untracked,
                truncated,
                ..Default::default()
            });
        };
        let branch = repo
            .head_name()
            .ok()
            .flatten()
            .map(|n| n.shorten().to_str_lossy().into_owned());
        let head = repo.head_id().ok().map(|id| id.to_hex().to_string());
        let index = repo.index_or_empty().map_err(|_| {
            DomainError::new(
                ErrorCode::IoError,
                "cannot read the Git index for the dirty-tree probe",
            )
        })?;
        let (head_map, head_capped) = head_tree_map(&repo);
        let (tracked, modified, mut deleted, staged_new, index_capped) =
            tracked_changes(&index, root, self.git.blob_alg, &head_map);
        let sparse_dirs = sparse_dir_paths(&index);
        for path in staged_deletions(&head_map, &tracked, &sparse_dirs, root) {
            deleted.insert(path);
        }
        let (untracked, untracked_capped) =
            collect_untracked(root, common, &tracked, staged_new, MAX_DIRTY_ENTRIES);
        Ok(DirtyState {
            branch,
            head,
            modified: modified.into_iter().collect(),
            deleted: deleted.into_iter().collect(),
            untracked,
            truncated: head_capped || index_capped || untracked_capped,
        })
    }
}

/// Classifies unconflicted, non-submodule index entries into tracked / modified / deleted sets and
/// staged-new paths, folding in staged (HEAD vs index) changes. Skip-worktree and sparse-directory
/// entries stay tracked but are never classified. Returns whether the entry walk was capped.
fn tracked_changes(
    index: &gix::index::State,
    root: &Path,
    alg: BlobHashAlg,
    head_map: &BTreeMap<String, String>,
) -> (
    BTreeSet<String>,
    BTreeSet<String>,
    BTreeSet<String>,
    Vec<String>,
    bool,
) {
    let mut tracked = BTreeSet::new();
    let mut modified = BTreeSet::new();
    let mut deleted = BTreeSet::new();
    let mut staged_new = Vec::new();
    let mut capped = false;
    for (examined, entry) in index.entries().iter().enumerate() {
        if examined >= MAX_DIRTY_ENTRIES {
            capped = true;
            break;
        }
        if entry.stage() != Stage::Unconflicted || entry.mode.is_submodule() {
            continue;
        }
        let Ok(rel) = std::str::from_utf8(entry.path(index).as_ref()) else {
            continue;
        };
        if validate_relative_path(rel, "dirty").is_err() || is_excluded_relative_path(rel) {
            continue;
        }
        tracked.insert(rel.to_owned());
        if entry.flags.contains(Flags::SKIP_WORKTREE) || entry.mode.is_sparse() {
            continue;
        }
        let full = root.join(rel);
        let Ok(meta) = fs::symlink_metadata(&full) else {
            deleted.insert(rel.to_owned());
            continue;
        };
        if meta.is_dir() {
            continue;
        }
        let Some(head_oid) = head_map.get(rel) else {
            staged_new.push(rel.to_owned());
            continue;
        };
        let staged_changed = entry.id.to_hex() != head_oid.as_str();
        let worktree_changed =
            !stat_unchanged(&entry.stat, &meta) && working_differs(entry, &full, &meta, alg);
        if staged_changed || worktree_changed {
            modified.insert(rel.to_owned());
        }
    }
    (tracked, modified, deleted, staged_new, capped)
}

/// Directory paths (with trailing `/`) that a sparse index records as one entry each.
fn sparse_dir_paths(index: &gix::index::State) -> BTreeSet<&str> {
    index
        .entries()
        .iter()
        .filter(|entry| entry.mode.is_sparse())
        .filter_map(|entry| entry.path(index).to_str().ok())
        .collect()
}

/// HEAD paths absent from the index and missing on disk are staged deletions, except those under a
/// sparse-directory entry. A HEAD path still on disk but out of the index is left to the untracked
/// walk, so it is never counted twice.
fn staged_deletions(
    head_map: &BTreeMap<String, String>,
    tracked: &BTreeSet<String>,
    sparse_dirs: &BTreeSet<&str>,
    root: &Path,
) -> Vec<String> {
    let mut out = Vec::new();
    for path in head_map.keys() {
        let in_sparse_dir = path
            .match_indices('/')
            .any(|(end, _)| sparse_dirs.contains(&path[..=end]));
        if tracked.contains(path) || in_sparse_dir {
            continue;
        }
        if validate_relative_path(path, "dirty").is_err() || is_excluded_relative_path(path) {
            continue;
        }
        if fs::symlink_metadata(root.join(path)).is_err() {
            out.push(path.clone());
        }
    }
    out
}

/// Maps every HEAD tree path to its blob hex via a bounded iterative traversal (empty on unborn
/// HEAD or unreadable tree, so staged files then count as new). Submodules are skipped. Returns
/// whether the traversal hit the entry cap.
fn head_tree_map(repo: &gix::Repository) -> (BTreeMap<String, String>, bool) {
    let mut map = BTreeMap::new();
    let Ok(tree_id) = repo.head_tree_id_or_empty() else {
        return (map, false);
    };
    let Ok(root) = repo.find_tree(tree_id) else {
        return (map, false);
    };
    let mut stack = vec![(root, String::new())];
    let mut visited = 0usize;
    let mut capped = false;
    while let Some((tree, prefix)) = stack.pop() {
        for entry in tree.iter().flatten() {
            if visited >= MAX_DIRTY_ENTRIES {
                capped = true;
                break;
            }
            visited += 1;
            let Ok(name) = std::str::from_utf8(entry.filename().as_ref()) else {
                continue;
            };
            let path = if prefix.is_empty() {
                name.to_owned()
            } else {
                format!("{prefix}/{name}")
            };
            if entry.mode().is_tree() {
                push_subtree(repo, entry.object_id(), path, &mut stack);
            } else if !entry.mode().is_commit() {
                map.insert(path, entry.oid().to_hex().to_string());
            }
        }
        if capped {
            break;
        }
    }
    (map, capped)
}

/// Pushes a loaded subtree onto the traversal stack, keeping the HEAD descent iterative/bounded.
fn push_subtree<'r>(
    repo: &'r gix::Repository,
    oid: gix::ObjectId,
    path: String,
    stack: &mut Vec<(gix::Tree<'r>, String)>,
) {
    if let Ok(sub) = repo.find_tree(oid) {
        stack.push((sub, path));
    }
}

/// Stat-first fast path: equal size and mtime mean the working file is treated as unchanged.
fn stat_unchanged(stat: &gix::index::entry::Stat, meta: &fs::Metadata) -> bool {
    let idx_mtime_ns =
        i64::from(stat.mtime.secs).saturating_mul(1_000_000_000) + i64::from(stat.mtime.nsecs);
    u64::from(stat.size) == meta.len() && idx_mtime_ns == metadata_mtime_ns(meta)
}

/// Hashes the working bytes (or symlink target) only after a stat mismatch and compares the blob
/// digest to the index object id. An oversize mismatch counts as modified without loading the file;
/// an unreadable file counts as changed.
fn working_differs(
    entry: &gix::index::Entry,
    full: &Path,
    meta: &fs::Metadata,
    alg: BlobHashAlg,
) -> bool {
    if meta.len() > MAX_DISCOVERY_INPUT_BYTES {
        return true;
    }
    let bytes = if meta.file_type().is_symlink() {
        match fs::read_link(full) {
            Ok(target) => target.to_string_lossy().into_owned().into_bytes(),
            Err(_) => return true,
        }
    } else {
        match fs::read(full) {
            Ok(bytes) => bytes,
            Err(_) => return true,
        }
    };
    let blob = hash_working_blob(alg, &bytes);
    !blob.ends_with(&entry.id.to_hex().to_string())
}

/// Builds the capped new/untracked list: staged-new paths first, then non-ignored worktree files
/// absent from the index, keeping at most [`MAX_UNTRACKED`]. The walk stops after `max_entries`
/// entries (files, directories and walk errors alike) and reports `truncated`.
fn collect_untracked(
    root: &Path,
    common_dir: Option<&Path>,
    tracked: &BTreeSet<String>,
    staged_new: Vec<String>,
    max_entries: usize,
) -> (Vec<String>, bool) {
    let mut truncated = staged_new.len() > MAX_UNTRACKED;
    let mut out: Vec<String> = staged_new.into_iter().take(MAX_UNTRACKED).collect();
    if truncated {
        return (out, true);
    }
    let walk = build_pruned_walker(root, common_dir).build();
    for (examined, entry) in walk.enumerate() {
        if examined >= max_entries {
            truncated = true;
            break;
        }
        let Ok(entry) = entry else {
            continue;
        };
        if !entry.file_type().is_some_and(|ft| ft.is_file()) {
            continue;
        }
        let Ok(rel) = entry.path().strip_prefix(root) else {
            continue;
        };
        let Some(rel_str) = rel.to_str() else {
            continue;
        };
        let rel = rel_str.replace('\\', "/");
        if tracked.contains(&rel) || is_excluded_relative_path(&rel) {
            continue;
        }
        if out.len() >= MAX_UNTRACKED {
            truncated = true;
            break;
        }
        out.push(rel);
    }
    (out, truncated)
}

#[cfg(test)]
#[allow(
    clippy::unwrap_used,
    clippy::expect_used,
    reason = "unit test fixture setup"
)]
mod tests {
    use super::*;

    fn state(modified: usize, deleted: usize, untracked: usize) -> DirtyState {
        DirtyState {
            branch: Some("b".into()),
            head: None,
            modified: (0..modified).map(|i| format!("m{i}.rs")).collect(),
            deleted: (0..deleted).map(|i| format!("d{i}.rs")).collect(),
            untracked: (0..untracked).map(|i| format!("u{i}.txt")).collect(),
            truncated: false,
        }
    }

    #[test]
    fn untracked_walk_stops_at_the_entry_cap() {
        let tmp = tempfile::TempDir::new().unwrap();
        for name in ["a.txt", "b.txt", "c.txt"] {
            fs::write(tmp.path().join(name), "x").unwrap();
        }
        let probe = |cap| collect_untracked(tmp.path(), None, &BTreeSet::new(), Vec::new(), cap);
        // The root directory is itself one walked entry, so the tree has four.
        let (paths, truncated) = probe(3);
        assert_eq!(paths, vec!["a.txt", "b.txt"]);
        assert!(truncated);
        let (paths, truncated) = probe(4);
        assert_eq!(paths.len(), 3);
        assert!(!truncated);
    }

    #[test]
    fn is_clean_reflects_all_three_sets() {
        assert!(DirtyState::default().is_clean());
        assert!(!state(1, 0, 0).is_clean());
        assert!(!state(0, 1, 0).is_clean());
        assert!(!state(0, 0, 1).is_clean());
    }

    #[test]
    fn truncated_state_is_never_clean() {
        let s = DirtyState {
            truncated: true,
            ..Default::default()
        };
        assert!(!s.is_clean(), "a capped probe must not report clean");
    }

    #[test]
    fn touched_files_caps_at_limit_minus_one_limit_and_limit_plus_one() {
        let s = state(2, 1, 2); // 5 paths total: m0,m1,d0,u0,u1
        assert_eq!(s.touched_files(4).len(), 4); // limit - 1
        assert_eq!(s.touched_files(5).len(), 5); // limit
        assert_eq!(s.touched_files(6).len(), 5); // limit + 1 (no extra paths)
        assert_eq!(
            s.touched_files(5),
            vec!["m0.rs", "m1.rs", "d0.rs", "u0.txt", "u1.txt"]
        );
        assert!(s.touched_files(0).is_empty());
    }
}
