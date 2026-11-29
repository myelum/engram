//! SQLite storage layer: private app-data layout, root registry, maintenance locks,
//! authoritative project ledger (`engram.db`), and disposable worktree cache (`cache.db`).

pub mod activity_read;
pub mod activity_store;
pub mod backup_restore;
pub mod cache;
pub mod cache_ops;
mod cache_rows;
mod cache_search;
pub mod handoff_store;
pub mod ledger;
pub mod ledger_boot;
pub mod ledger_check;
pub mod ledger_commit;
mod ledger_init;
pub mod ledger_inspect;
pub mod ledger_read;
pub mod ledger_resume;
pub mod ledger_sets;
pub mod ledger_tx;
pub mod migrations;
mod ticket_commit;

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
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            let mut b = fs::DirBuilder::new();
            b.recursive(true).mode(0o700);
            b.create(dir).map_err(|_| {
                DomainError::new(ErrorCode::IoError, "failed to create private dir")
            })?;
        }
        #[cfg(not(unix))]
        {
            fs::create_dir_all(dir).map_err(|_| {
                DomainError::new(ErrorCode::IoError, "failed to create private dir")
            })?;
        }
        set_private_dir_mode(dir)?;
    }
    verify_private_path(dir, true)
}

/// Creates a private regular file with owner-only `0600` mode at creation time (Unix).
pub fn open_private_file_create(path: &Path, create_new: bool) -> Result<File, DomainError> {
    let mut opts = OpenOptions::new();
    opts.read(true).write(true);
    if create_new {
        opts.create_new(true);
    } else {
        opts.create(true).truncate(true);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts.open(path).map_err(|e| {
        if e.kind() == std::io::ErrorKind::AlreadyExists {
            DomainError::new(ErrorCode::Conflict, "destination file already exists")
        } else {
            DomainError::new(ErrorCode::IoError, "failed to create private file")
        }
    })
}

/// Atomically publishes a staged file to `dest` without replacing an existing destination.
pub fn publish_file_no_clobber(staged: &Path, dest: &Path) -> Result<(), DomainError> {
    match fs::hard_link(staged, dest) {
        Ok(()) => {
            let _ = fs::remove_file(staged);
            Ok(())
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Err(DomainError::new(
            ErrorCode::Conflict,
            "destination file already exists; refusing to overwrite",
        )),
        Err(_) => Err(DomainError::new(
            ErrorCode::IoError,
            "failed publishing file without clobber",
        )),
    }
}

/// Atomically publishes a staged directory to `dest` without replacing an existing directory.
pub fn publish_dir_no_clobber(staged: &Path, dest: &Path) -> Result<(), DomainError> {
    #[cfg(target_os = "linux")]
    {
        match rustix::fs::renameat_with(
            rustix::fs::CWD,
            staged,
            rustix::fs::CWD,
            dest,
            rustix::fs::RenameFlags::NOREPLACE,
        ) {
            Ok(()) => Ok(()),
            Err(e) if e == rustix::io::Errno::EXIST || e == rustix::io::Errno::NOTEMPTY => {
                Err(DomainError::new(
                    ErrorCode::Conflict,
                    "destination directory already exists; refusing to overwrite",
                ))
            }
            Err(_) => Err(DomainError::new(
                ErrorCode::IoError,
                "failed publishing restored directory",
            )),
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        match fs::symlink_metadata(dest) {
            Ok(_) => Err(DomainError::new(
                ErrorCode::Conflict,
                "destination directory already exists; refusing to overwrite",
            )),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                fs::rename(staged, dest).map_err(|_| {
                    DomainError::new(ErrorCode::IoError, "failed publishing restored directory")
                })
            }
            Err(_) => Err(DomainError::new(
                ErrorCode::IoError,
                "failed checking destination directory",
            )),
        }
    }
}

/// Maps a statement-level SQLite write error while preserving `Busy` and `DiskFull` codes.
#[must_use]
pub fn map_sqlite_stmt_err(err: &rusqlite::Error, fallback_msg: &'static str) -> DomainError {
    if crate::store::cache::is_sqlite_busy(err) {
        DomainError::new(ErrorCode::Busy, "ledger writer busy")
    } else if is_sqlite_disk_full(err) {
        DomainError::new(ErrorCode::DiskFull, "storage exhausted during ledger write")
    } else {
        DomainError::new(ErrorCode::IoError, fallback_msg)
    }
}

/// Maps a SQLite read error so transient `BUSY`/`IOERR`/`FULL` never masquerade as fatal `Corrupt`.
#[must_use]
pub fn map_sqlite_read_err(err: &rusqlite::Error, corrupt_msg: &'static str) -> DomainError {
    if crate::store::cache::is_sqlite_busy(err) {
        return DomainError::new(ErrorCode::Busy, "ledger database is busy; retry shortly");
    }
    if is_sqlite_disk_full(err) {
        return DomainError::new(ErrorCode::DiskFull, "storage exhausted");
    }
    match err.sqlite_error_code() {
        Some(rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase) => {
            DomainError::new(ErrorCode::Corrupt, corrupt_msg)
        }
        Some(_) => DomainError::new(ErrorCode::IoError, "transient ledger read I/O failure"),
        None => DomainError::new(ErrorCode::Corrupt, corrupt_msg),
    }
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

/// Refuses unsafe ownership, symlinks/reparse points, special files, or group/world permissions.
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
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(DomainError::new(
                ErrorCode::PermissionDenied,
                "refusing reparse point in private storage directory",
            ));
        }
    }
    let type_ok = if expect_dir {
        meta.is_dir()
    } else {
        meta.is_file()
    };
    if !type_ok {
        return Err(DomainError::new(
            ErrorCode::Corrupt,
            "unexpected filesystem entry type in storage directory",
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let euid = rustix::process::geteuid().as_raw();
        if meta.uid() != euid {
            return Err(DomainError::new(
                ErrorCode::PermissionDenied,
                "storage path is not owned by the current user",
            ));
        }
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

/// Verifies a SQLite database file and any existing `-wal` / `-shm` sidecars (including dangling
/// symlinks) are private regular files owned by the current user.
pub fn verify_db_and_sidecars(db_path: &Path) -> Result<(), DomainError> {
    verify_private_path(db_path, false)?;
    for suffix in ["-wal", "-shm"] {
        let sidecar = PathBuf::from(format!("{}{}", db_path.to_string_lossy(), suffix));
        match fs::symlink_metadata(&sidecar) {
            Ok(_) => verify_private_path(&sidecar, false)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => {
                return Err(DomainError::new(
                    ErrorCode::IoError,
                    "failed inspecting SQLite sidecar metadata",
                ));
            }
        }
    }
    Ok(())
}

/// Returns true when a rusqlite error indicates SQLite ran out of disk space (`SQLITE_FULL`).
#[must_use]
pub fn is_sqlite_disk_full(err: &rusqlite::Error) -> bool {
    matches!(err.sqlite_error_code(), Some(rusqlite::ErrorCode::DiskFull))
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
    let tmp_path = data_dir.join(format!(".roots.json.tmp.{}", uuid::Uuid::new_v4()));
    let bytes = serde_json::to_vec_pretty(reg)
        .map_err(|_| DomainError::new(ErrorCode::InternalError, "registry serialization failed"))?;
    {
        let mut f = open_private_file_create(&tmp_path, true)?;
        f.write_all(&bytes)
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed to write temp registry"))?;
        f.sync_all()
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed to fsync temp registry"))?;
    }
    fs::rename(&tmp_path, &reg_path).map_err(|_| {
        let _ = fs::remove_file(&tmp_path);
        DomainError::new(ErrorCode::IoError, "failed to replace root registry")
    })?;
    sync_dir(data_dir)?;
    Ok(())
}

/// Serializes read-modify-write updates to `roots.json` under `<data_dir>/roots.lock`.
pub fn update_root_registry<F>(data_dir: &Path, mutate: F) -> Result<(), DomainError>
where
    F: FnOnce(&mut RootRegistryFile),
{
    ensure_private_dir(data_dir)?;
    let lock_path = data_dir.join("roots.lock");
    let lock_file = open_lock_file(&lock_path)?;
    lock_file
        .lock()
        .map_err(|_| DomainError::new(ErrorCode::Busy, "failed acquiring root registry lock"))?;
    let mut reg = load_root_registry(data_dir)?;
    mutate(&mut reg);
    save_root_registry(data_dir, &reg)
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
    let mut opts = OpenOptions::new();
    opts.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let file = opts
        .open(lock_path)
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed to open maintenance lock"))?;
    verify_private_path(lock_path, false)?;
    Ok(file)
}

/// Fsyncs a directory for POSIX crash atomicity after renames, propagating errors on Unix.
pub fn sync_dir(dir: &Path) -> Result<(), DomainError> {
    #[cfg(unix)]
    {
        let f = File::open(dir)
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed opening dir for fsync"))?;
        f.sync_all()
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed fsyncing directory"))?;
    }
    #[cfg(not(unix))]
    {
        let _ = dir;
    }
    Ok(())
}

/// Computes file size in bytes, returning 0 if the file does not exist.
#[must_use]
pub fn file_size_or_zero(path: &Path) -> u64 {
    fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}
