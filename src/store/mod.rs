//! SQLite storage layer: private app-data layout, root registry, maintenance locks,
//! authoritative project ledger (`engram.db`), and disposable worktree cache (`cache.db`).

pub mod activity_read;
pub mod activity_store;
pub mod cache;
pub mod cache_ops;
pub mod ledger;
pub mod ledger_boot;
pub mod ledger_check;
pub mod ledger_commit;
pub mod ledger_inspect;
pub mod ledger_read;
pub mod ledger_sets;
pub mod ledger_tx;
pub mod migrations;

use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::contract::{DomainError, ErrorCode};

/// Default local ledger storage cap (512 MiB, with 32 MiB reserved WAL headroom).
pub const DEFAULT_LEDGER_STORAGE_CAP_BYTES: u64 = 512 * 1024 * 1024;
/// Reserved headroom inside the storage cap for WAL/checkpoint writes.
pub const STORAGE_CAP_WAL_RESERVE_BYTES: u64 = 32 * 1024 * 1024;

/// Resolved filesystem layout for one registered project + worktree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProjectPaths {
    pub data_dir: PathBuf,
    pub project_key: String,
    pub project_dir: PathBuf,
    pub ledger_db: PathBuf,
    pub maintenance_lock: PathBuf,
    pub root_id: String,
    pub root_path: PathBuf,
    pub worktree_cache_dir: PathBuf,
    pub cache_db: PathBuf,
}

/// Persisted root mapping stored in `<data_dir>/roots.json` (private 0600 file).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct RootRegistryFile {
    pub roots: BTreeMap<String, RegisteredRootEntry>,
}

/// One registered worktree entry in the local user root registry.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RegisteredRootEntry {
    pub project_key: String,
    pub root_id: String,
    pub fs_identity: String,
}

/// Resolves the OS user's private application-data directory (`ENGRAM_DATA_DIR` overrides for isolation).
pub fn resolve_data_dir() -> Result<PathBuf, DomainError> {
    if let Ok(override_dir) = std::env::var("ENGRAM_DATA_DIR")
        && !override_dir.trim().is_empty()
    {
        return Ok(PathBuf::from(override_dir));
    }
    let base = dirs::data_local_dir().ok_or_else(|| {
        DomainError::new(
            ErrorCode::IoError,
            "cannot resolve user private application-data directory",
        )
    })?;
    Ok(base.join("engram"))
}

/// Ensures a directory exists with owner-only `0700` permissions (Unix) and verifies ownership/mode.
pub fn ensure_private_dir(dir: &Path) -> Result<(), DomainError> {
    if !dir.exists() {
        fs::create_dir_all(dir)
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed to create private dir"))?;
        set_private_dir_mode(dir)?;
    }
    verify_private_path(dir, true)
}

/// Sets owner-only `0600` permissions on a file (Unix).
pub fn set_private_file_mode(path: &Path) -> Result<(), DomainError> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let perms = fs::Permissions::from_mode(0o600);
        fs::set_permissions(path, perms)
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed to set 0600 permissions"))?;
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
    Ok(())
}

/// Sets owner-only `0700` permissions on a directory (Unix).
pub fn set_private_dir_mode(path: &Path) -> Result<(), DomainError> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let perms = fs::Permissions::from_mode(0o700);
        fs::set_permissions(path, perms)
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed to set 0700 permissions"))?;
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
    Ok(())
}

/// Refuses unsafe ownership or group/world permissions (`ARCHITECTURE.md:175`).
pub fn verify_private_path(path: &Path, expect_dir: bool) -> Result<(), DomainError> {
    let meta = fs::symlink_metadata(path).map_err(|_| {
        DomainError::new(
            ErrorCode::IoError,
            "failed to inspect storage path metadata",
        )
    })?;
    if meta.file_type().is_symlink() {
        return Err(DomainError::new(
            ErrorCode::PermissionDenied,
            "refusing symlink in private storage directory",
        ));
    }
    if expect_dir != meta.is_dir() {
        return Err(DomainError::new(
            ErrorCode::Corrupt,
            "unexpected filesystem entry type in storage directory",
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let mode = meta.mode() & 0o777;
        if mode & 0o077 != 0 {
            return Err(DomainError::new(
                ErrorCode::PermissionDenied,
                "storage path permissions are too permissive; require owner-only 0700/0600",
            ));
        }
    }
    Ok(())
}

/// Computes a stable OS filesystem identity string for a canonical directory path.
pub fn path_fs_identity(path: &Path) -> Result<String, DomainError> {
    let meta = fs::metadata(path).map_err(|_| {
        DomainError::new(ErrorCode::IoError, "failed to read root directory metadata")
    })?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Ok(format!("unix:{}:{}", meta.dev(), meta.ino()))
    }
    #[cfg(not(unix))]
    {
        let _ = meta;
        Ok(format!("path:{}", path.to_string_lossy()))
    }
}

/// Derives deterministic project key (hex SHA-256) from canonical Git common dir or directory root.
#[must_use]
pub fn compute_project_key(git_common_dir: Option<&Path>, canonical_root: &Path) -> String {
    let mut hasher = Sha256::new();
    if let Some(common) = git_common_dir {
        hasher.update(b"git:");
        hasher.update(common.to_string_lossy().as_bytes());
    } else {
        hasher.update(b"dir:");
        hasher.update(canonical_root.to_string_lossy().as_bytes());
    }
    hex::encode(hasher.finalize())
}

/// Derives deterministic short root ID (`wt-<16 hex>`) for one canonical worktree root.
#[must_use]
pub fn compute_root_id(canonical_root: &Path) -> String {
    let digest = Sha256::digest(canonical_root.to_string_lossy().as_bytes());
    format!("wt-{}", &hex::encode(digest)[..16])
}

/// Builds `ProjectPaths` for a `(data_dir, project_key, root_id, root_path)`.
#[must_use]
pub fn build_project_paths(
    data_dir: PathBuf,
    project_key: String,
    root_id: String,
    root_path: PathBuf,
) -> ProjectPaths {
    let project_dir = data_dir.join("projects").join(&project_key);
    let ledger_db = project_dir.join("engram.db");
    let maintenance_lock = project_dir.join("maintenance.lock");
    let worktree_cache_dir = project_dir.join("worktrees").join(&root_id);
    let cache_db = worktree_cache_dir.join("cache.db");
    ProjectPaths {
        data_dir,
        project_key,
        project_dir,
        ledger_db,
        maintenance_lock,
        root_id,
        root_path,
        worktree_cache_dir,
        cache_db,
    }
}

/// Loads the user's private root registry file (`roots.json`).
pub fn load_root_registry(data_dir: &Path) -> Result<RootRegistryFile, DomainError> {
    let reg_path = data_dir.join("roots.json");
    if !reg_path.exists() {
        return Ok(RootRegistryFile::default());
    }
    verify_private_path(&reg_path, false)?;
    let bytes = fs::read(&reg_path)
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed to read root registry"))?;
    serde_json::from_slice(&bytes)
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "root registry JSON is corrupt"))
}

/// Atomically writes `roots.json` (temp file + fsync + rename + parent dir fsync, mode 0600).
pub fn save_root_registry(data_dir: &Path, reg: &RootRegistryFile) -> Result<(), DomainError> {
    ensure_private_dir(data_dir)?;
    let reg_path = data_dir.join("roots.json");
    let tmp_path = data_dir.join(format!(".roots.json.tmp.{}", std::process::id()));
    let bytes = serde_json::to_vec_pretty(reg)
        .map_err(|_| DomainError::new(ErrorCode::InternalError, "registry serialization failed"))?;
    {
        let mut f = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(&tmp_path)
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed to create temp registry"))?;
        set_private_file_mode(&tmp_path)?;
        f.write_all(&bytes)
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed to write temp registry"))?;
        f.sync_all()
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed to fsync temp registry"))?;
    }
    fs::rename(&tmp_path, &reg_path)
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed to replace root registry"))?;
    sync_dir(data_dir);
    Ok(())
}

/// Finds the registered worktree root containing `target_dir` (longest canonical prefix match)
/// and verifies its filesystem identity matches the registration.
pub fn resolve_registered_root(
    data_dir: &Path,
    target_dir: &Path,
) -> Result<ProjectPaths, DomainError> {
    let canonical = fs::canonicalize(target_dir).map_err(|_| {
        DomainError::new(
            ErrorCode::UnregisteredRoot,
            "target root path cannot be resolved",
        )
    })?;
    let reg = load_root_registry(data_dir)?;

    let mut best: Option<(&String, &RegisteredRootEntry)> = None;
    for (root_str, entry) in &reg.roots {
        let registered_path = Path::new(root_str);
        if canonical == registered_path || canonical.starts_with(registered_path) {
            let replace = best.is_none_or(|(b, _)| root_str.len() > b.len());
            if replace {
                best = Some((root_str, entry));
            }
        }
    }
    let Some((root_str, entry)) = best else {
        return Err(DomainError::new(
            ErrorCode::UnregisteredRoot,
            "directory is not under a registered engram root; run `engram init --root DIR`",
        ));
    };
    let root_path = PathBuf::from(root_str);
    let current_id = path_fs_identity(&root_path)?;
    if current_id != entry.fs_identity {
        return Err(DomainError::new(
            ErrorCode::UnregisteredRoot,
            "registered root filesystem identity changed; rebind explicitly with `engram init`",
        ));
    }
    Ok(build_project_paths(
        data_dir.to_path_buf(),
        entry.project_key.clone(),
        entry.root_id.clone(),
        root_path,
    ))
}

/// RAII guard holding either a shared (normal client) or exclusive (`migrate`/`restore`) lock on
/// `<project_dir>/maintenance.lock`.
pub struct MaintenanceLockGuard {
    _file: File,
}

impl MaintenanceLockGuard {
    /// Acquires a non-blocking shared lock; returns `Busy` if an exclusive maintenance op is active.
    pub fn acquire_shared(lock_path: &Path) -> Result<Self, DomainError> {
        let file = open_lock_file(lock_path)?;
        file.try_lock_shared().map_err(|_| {
            DomainError::new(
                ErrorCode::Busy,
                "project maintenance lock is held exclusively; retry shortly",
            )
        })?;
        Ok(Self { _file: file })
    }

    /// Acquires a non-blocking exclusive lock for `migrate`; fails with `Busy` if clients are open.
    pub fn acquire_exclusive(lock_path: &Path) -> Result<Self, DomainError> {
        let file = open_lock_file(lock_path)?;
        file.try_lock().map_err(|_| {
            DomainError::new(
                ErrorCode::Busy,
                "active clients hold the project open; quiesce clients before maintenance",
            )
        })?;
        Ok(Self { _file: file })
    }
}

fn open_lock_file(lock_path: &Path) -> Result<File, DomainError> {
    let exists = lock_path.exists();
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(lock_path)
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed to open maintenance lock"))?;
    if !exists {
        set_private_file_mode(lock_path)?;
    } else {
        verify_private_path(lock_path, false)?;
    }
    Ok(file)
}

/// Best-effort directory fsync for POSIX crash atomicity after renames.
pub fn sync_dir(dir: &Path) {
    if let Ok(f) = File::open(dir) {
        let _ = f.sync_all();
    }
}

/// Computes file size in bytes, returning 0 if the file does not exist.
#[must_use]
pub fn file_size_or_zero(path: &Path) -> u64 {
    fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}
