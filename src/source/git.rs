//! In-process `gix` repository inspection, worktree common-dir resolution, and working-byte
//! Git blob hashing (SHA-1 or SHA-256) without invoking any external `git` executable.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use sha1::Sha1;
use sha2::{Digest, Sha256};

use crate::source::paths::{is_excluded_relative_path, language_for_path, metadata_mtime_ns};

/// Blob hash algorithm matching the bound repository's object format (or SHA-256 outside Git).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BlobHashAlg {
    Sha1,
    Sha256,
}

/// Discovered Git repository context for one worktree root.
#[derive(Debug, Clone)]
pub struct GitWorktreeInfo {
    pub common_dir: Option<PathBuf>,
    pub git_dir: Option<PathBuf>,
    pub blob_alg: BlobHashAlg,
}

/// One tracked index entry summary used as a fast discovery hint (`ARCHITECTURE.md:150`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrackedIndexHint {
    pub rel_path: String,
    pub index_oid: String,
    pub index_size: u64,
    pub index_mtime_secs: i64,
}

/// Discovers Git metadata in-process using `gix` (no external `git` subprocess).
#[must_use]
pub fn inspect_git_worktree(canonical_root: &Path) -> GitWorktreeInfo {
    let Ok(repo) = gix::discover(canonical_root) else {
        return GitWorktreeInfo {
            common_dir: None,
            git_dir: None,
            blob_alg: BlobHashAlg::Sha256,
        };
    };
    let common_dir = fs::canonicalize(repo.common_dir()).ok();
    let git_dir = fs::canonicalize(repo.git_dir()).ok();
    let blob_alg = match repo.object_hash() {
        gix::hash::Kind::Sha1 => BlobHashAlg::Sha1,
        gix::hash::Kind::Sha256 => BlobHashAlg::Sha256,
        _ => BlobHashAlg::Sha256,
    };
    GitWorktreeInfo {
        common_dir,
        git_dir,
        blob_alg,
    }
}

/// Computes the exact working-byte blob digest:
/// `hash("blob " + decimal_length + NUL + bytes)` tagged as `sha1:<hex>` or `sha256:<hex>`.
/// Never runs clean/smudge filters and never writes Git objects (`ARCHITECTURE.md:155`).
#[must_use]
pub fn hash_working_blob(alg: BlobHashAlg, bytes: &[u8]) -> String {
    let header = format!("blob {}\0", bytes.len());
    match alg {
        BlobHashAlg::Sha1 => {
            let mut h = Sha1::new();
            h.update(header.as_bytes());
            h.update(bytes);
            format!("sha1:{}", hex::encode(h.finalize()))
        }
        BlobHashAlg::Sha256 => {
            let mut h = Sha256::new();
            h.update(header.as_bytes());
            h.update(bytes);
            format!("sha256:{}", hex::encode(h.finalize()))
        }
    }
}

/// Computes a lightweight baseline identifier for the current Git HEAD + index file state
/// (or root dir mtime outside Git) so discovery invalidates its watermark when baseline changes.
#[must_use]
pub fn compute_worktree_baseline(root: &Path, git: &GitWorktreeInfo) -> String {
    let mut h = Sha256::new();
    if let Some(git_dir) = &git.git_dir {
        if let Ok(repo) = gix::open(root)
            && let Ok(head_id) = repo.head_id()
        {
            h.update(head_id.to_hex().to_string().as_bytes());
        }
        let idx_path = git_dir.join("index");
        if let Ok(meta) = fs::metadata(&idx_path) {
            h.update(meta.len().to_le_bytes());
            h.update(metadata_mtime_ns(&meta).to_le_bytes());
        }
    } else if let Ok(meta) = fs::metadata(root) {
        h.update(metadata_mtime_ns(&meta).to_le_bytes());
    }
    hex::encode(h.finalize())[..16].to_owned()
}

/// Reads eligible tracked source file hints from the Git index in deterministic binary path order.
/// Returns `None` outside Git repositories or if the index cannot be opened.
#[must_use]
pub fn read_git_index_hints(root: &Path) -> Option<BTreeMap<String, TrackedIndexHint>> {
    let repo = gix::open(root).ok()?;
    let index = repo.index_or_empty().ok()?;
    let mut map = BTreeMap::new();
    for entry in index.entries() {
        let path_bytes = entry.path(&index);
        let Ok(rel_path) = std::str::from_utf8(path_bytes.as_ref()) else {
            continue;
        };
        if language_for_path(rel_path).is_none() || is_excluded_relative_path(rel_path) {
            continue;
        }
        let oid = entry.id.to_hex().to_string();
        map.insert(
            rel_path.to_owned(),
            TrackedIndexHint {
                rel_path: rel_path.to_owned(),
                index_oid: oid,
                index_size: u64::from(entry.stat.size),
                index_mtime_secs: i64::from(entry.stat.mtime.secs),
            },
        );
    }
    Some(map)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha1_blob_matches_canonical_git_hash_object() {
        // Known git hash-object for "hello\n": ce013625030ba8dba906f756967f9e9ca394464a
        assert_eq!(
            hash_working_blob(BlobHashAlg::Sha1, b"hello\n"),
            "sha1:ce013625030ba8dba906f756967f9e9ca394464a"
        );
        let s256 = hash_working_blob(BlobHashAlg::Sha256, b"hello\n");
        assert!(s256.starts_with("sha256:") && s256.len() == 71);
    }
}
