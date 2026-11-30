//! Filesystem walk of one worktree root for source discovery: `.gitignore`-aware, sorted,
//! symlink-free traversal that prunes excluded directories and nested `.git` boundaries
//! (nested repos, linked worktrees, submodules) before descent.

use std::collections::HashMap;
use std::fs;
use std::path::Path;

use ignore::WalkBuilder;

use crate::source::paths::{EXCLUDED_DIRS, is_excluded_relative_path, language_for_path};
use crate::store::roots::has_git_entry;

/// Memoised per-directory test for root-relative paths that sit behind a nested `.git` boundary.
pub(crate) struct NestedBoundaries<'a> {
    root: &'a Path,
    dirs: HashMap<String, bool>,
}

impl<'a> NestedBoundaries<'a> {
    pub(crate) fn new(root: &'a Path) -> Self {
        Self {
            root,
            dirs: HashMap::new(),
        }
    }

    /// True when any directory between the root and `rel_path`'s leaf holds a `.git` entry.
    pub(crate) fn contains(&mut self, rel_path: &str) -> bool {
        rel_path.match_indices('/').any(|(end, _)| {
            let dir = &rel_path[..end];
            if let Some(&nested) = self.dirs.get(dir) {
                return nested;
            }
            let nested = has_git_entry(&self.root.join(dir));
            self.dirs.insert(dir.to_owned(), nested);
            nested
        })
    }
}

/// Builds the sorted, pruned directory walker shared by bounded discovery and full enumeration.
pub(crate) fn build_pruned_walker(root: &Path, git_common_dir: Option<&Path>) -> WalkBuilder {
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
            if entry.depth() == 0 || !entry.file_type().is_some_and(|ft| ft.is_dir()) {
                return true;
            }
            let excluded = entry
                .file_name()
                .to_str()
                .is_some_and(|name| EXCLUDED_DIRS.contains(&name));
            !excluded && !has_git_entry(entry.path())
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

/// Lists every eligible source file under `root` as sorted root-relative `/` paths.
pub(crate) fn walk_worktree_files(root: &Path, git_common_dir: Option<&Path>) -> Vec<String> {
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
