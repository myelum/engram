//! Root-confined file opening, OS directory-entry spelling `pathKey`, handle identity checks,
//! and non-overridable VCS/secret/build exclusions (`ARCHITECTURE.md:176`).

use std::fs::{self, File, Metadata};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use crate::contract::{SkippedCounts, detect_secret, limits};

/// Hard file input cap for L2 hashing and tree-sitter parsing (1 MiB).
pub const MAX_SOURCE_FILE_BYTES: u64 = 1_048_576;

/// Supported compiled-in source languages (`ARCHITECTURE.md:156`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SourceLanguage {
    Rust,
    TypeScript,
    Tsx,
    JavaScript,
    Jsx,
    Python,
    Sql,
}

/// Reason a candidate file was skipped during inspection or indexing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileSkipReason {
    Missing,
    Denied,
    TooLarge,
    NonUtf8,
    Secret,
    ParseError,
    Raced,
    Unsupported,
}

impl FileSkipReason {
    /// Increments the matching counter on a wire `SkippedCounts` breakdown.
    pub fn record(self, skipped: &mut SkippedCounts) {
        match self {
            Self::Denied => skipped.denied += 1,
            Self::TooLarge => skipped.too_large += 1,
            Self::NonUtf8 => skipped.non_utf8 += 1,
            Self::Secret => skipped.secret += 1,
            Self::ParseError => skipped.parse_error += 1,
            Self::Raced => skipped.busy += 1,
            Self::Missing | Self::Unsupported => {}
        }
    }
}

/// Verified working-file bytes and stable handle identity read under a registered root.
#[derive(Debug, Clone)]
pub struct VerifiedFileRead {
    pub path_key: String,
    pub handle_identity: String,
    pub size: u64,
    pub mtime_ns: i64,
    pub bytes: Vec<u8>,
}

/// Non-overridable excluded directory component names.
const EXCLUDED_DIRS: &[&str] = &[
    ".git",
    ".hg",
    ".svn",
    "target",
    "node_modules",
    "dist",
    "build",
    ".venv",
    "venv",
    "__pycache__",
    ".next",
    ".svelte-kit",
    ".cache",
    "vendor",
];

/// Non-overridable excluded sensitive/binary filenames.
const EXCLUDED_FILENAMES: &[&str] = &[
    ".env",
    "id_rsa",
    "id_ed25519",
    "id_ecdsa",
    "credentials.json",
    "secrets.json",
    "auth.json",
    ".netrc",
    ".npmrc",
    ".pypirc",
];

/// Non-overridable excluded sensitive/DB extensions.
const EXCLUDED_EXTENSIONS: &[&str] = &[
    "pem", "key", "p12", "pfx", "jks", "kdbx", "db", "db-wal", "db-shm", "sqlite", "sqlite3",
    "exe", "dll", "so", "dylib", "wasm", "png", "jpg", "jpeg", "gif", "pdf", "zip", "tar", "gz",
];

/// Maps an allowed source extension to its `SourceLanguage`.
#[must_use]
pub fn language_for_path(path: &str) -> Option<SourceLanguage> {
    let ext = Path::new(path).extension()?.to_str()?;
    match ext.to_ascii_lowercase().as_str() {
        "rs" => Some(SourceLanguage::Rust),
        "ts" | "mts" | "cts" => Some(SourceLanguage::TypeScript),
        "tsx" => Some(SourceLanguage::Tsx),
        "js" | "mjs" | "cjs" => Some(SourceLanguage::JavaScript),
        "jsx" => Some(SourceLanguage::Jsx),
        "py" | "pyi" => Some(SourceLanguage::Python),
        "sql" => Some(SourceLanguage::Sql),
        _ => None,
    }
}

/// Returns true if any component or filename falls under non-overridable exclusions.
#[must_use]
pub fn is_excluded_relative_path(rel_path: &str) -> bool {
    let parts: Vec<&str> = rel_path.split('/').collect();
    if parts.is_empty() {
        return true;
    }
    for dir in &parts[..parts.len().saturating_sub(1)] {
        if EXCLUDED_DIRS.contains(dir) {
            return true;
        }
    }
    let file_name = parts[parts.len() - 1];
    let lower_name = file_name.to_ascii_lowercase();
    if lower_name.starts_with(".env") || EXCLUDED_FILENAMES.contains(&lower_name.as_str()) {
        return true;
    }
    if let Some(ext) = Path::new(file_name).extension().and_then(|e| e.to_str())
        && EXCLUDED_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str())
    {
        return true;
    }
    detect_secret(rel_path).is_some()
}

/// Validates a root-relative path component-by-component, resolves exact OS directory-entry
/// spelling for `pathKey`, opens the regular file (rejecting symlinks/devices), reads up to
/// 1 MiB, and verifies handle identity before and after the read (`ARCHITECTURE.md:159, 176`).
pub fn read_confined_file(
    root: &Path,
    rel_path: &str,
    require_utf8: bool,
) -> Result<VerifiedFileRead, FileSkipReason> {
    if rel_path.is_empty()
        || rel_path.len() > limits::PATH
        || rel_path.starts_with('/')
        || rel_path.ends_with('/')
        || rel_path.contains('\\')
        || rel_path.contains('\0')
        || rel_path.contains(':')
    {
        return Err(FileSkipReason::Denied);
    }
    if is_excluded_relative_path(rel_path) {
        return Err(FileSkipReason::Denied);
    }

    let (full_path, exact_key) = resolve_confined_spelling(root, rel_path)?;
    let meta_path = fs::symlink_metadata(&full_path).map_err(map_io_to_skip)?;
    if meta_path.file_type().is_symlink() || !meta_path.is_file() {
        return Err(FileSkipReason::Denied);
    }
    if meta_path.len() > MAX_SOURCE_FILE_BYTES {
        return Err(FileSkipReason::TooLarge);
    }

    let file = File::open(&full_path).map_err(map_io_to_skip)?;
    let before = file.metadata().map_err(map_io_to_skip)?;
    if !before.is_file() {
        return Err(FileSkipReason::Denied);
    }
    if before.len() > MAX_SOURCE_FILE_BYTES {
        return Err(FileSkipReason::TooLarge);
    }
    let before_id = handle_identity(&before, &exact_key);
    let before_mtime = metadata_mtime_ns(&before);
    let before_size = before.len();

    let mut buf = Vec::with_capacity(usize::try_from(before_size).unwrap_or(0).min(65_536));
    let limit = MAX_SOURCE_FILE_BYTES + 1;
    let mut handle = file.take(limit);
    handle.read_to_end(&mut buf).map_err(map_io_to_skip)?;
    if (buf.len() as u64) > MAX_SOURCE_FILE_BYTES {
        return Err(FileSkipReason::TooLarge);
    }
    let file = handle.into_inner();

    let after = file.metadata().map_err(map_io_to_skip)?;
    let path_after = fs::symlink_metadata(&full_path).map_err(map_io_to_skip)?;
    if path_after.file_type().is_symlink() {
        return Err(FileSkipReason::Denied);
    }
    let after_id = handle_identity(&after, &exact_key);
    let path_id = handle_identity(&path_after, &exact_key);
    if after_id != before_id
        || path_id != before_id
        || after.len() != before_size
        || (buf.len() as u64) != before_size
        || metadata_mtime_ns(&after) != before_mtime
    {
        return Err(FileSkipReason::Raced);
    }

    if require_utf8 && std::str::from_utf8(&buf).is_err() {
        return Err(FileSkipReason::NonUtf8);
    }

    Ok(VerifiedFileRead {
        path_key: exact_key,
        handle_identity: before_id,
        size: before_size,
        mtime_ns: before_mtime,
        bytes: buf,
    })
}

/// Walks every component under `root`, refusing symlinks and recovering each directory entry's
/// exact UTF-8 OS spelling (`pathKey`). Rejects ambiguous case/normalization aliases.
pub fn resolve_confined_spelling(
    root: &Path,
    rel_path: &str,
) -> Result<(PathBuf, String), FileSkipReason> {
    let mut cur = root.to_path_buf();
    let mut exact_parts = Vec::new();
    let components: Vec<&str> = rel_path.split('/').collect();

    for (idx, comp) in components.iter().enumerate() {
        if comp.is_empty() || *comp == "." || *comp == ".." {
            return Err(FileSkipReason::Denied);
        }
        let candidate = cur.join(comp);
        let lmeta = fs::symlink_metadata(&candidate).map_err(map_io_to_skip)?;
        if lmeta.file_type().is_symlink() {
            return Err(FileSkipReason::Denied);
        }
        let is_last = idx + 1 == components.len();
        if !is_last && !lmeta.is_dir() {
            return Err(FileSkipReason::Denied);
        }

        let exact_name = recover_os_entry_name(&cur, comp, &lmeta)?;
        exact_parts.push(exact_name.clone());
        cur.push(exact_name);
    }

    let exact_key = exact_parts.join("/");
    if exact_key.len() > limits::PATH || is_excluded_relative_path(&exact_key) {
        return Err(FileSkipReason::Denied);
    }
    Ok((cur, exact_key))
}

fn recover_os_entry_name(
    parent: &Path,
    requested: &str,
    target_meta: &Metadata,
) -> Result<String, FileSkipReason> {
    // Fast exact match on case-sensitive Unix: if parent contains the exact UTF-8 spelling, verify via target handle.
    let target_id = handle_identity(target_meta, requested);
    let mut exact_match: Option<String> = None;
    let mut same_handle_matches: Vec<String> = Vec::new();

    let entries = fs::read_dir(parent).map_err(map_io_to_skip)?;
    for entry in entries {
        let entry = entry.map_err(map_io_to_skip)?;
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        if name == requested {
            exact_match = Some(name);
            break;
        }
        if let Ok(emeta) = fs::symlink_metadata(entry.path())
            && !emeta.file_type().is_symlink()
            && handle_identity(&emeta, &name) == target_id
        {
            same_handle_matches.push(name);
        }
    }
    if let Some(exact) = exact_match {
        return Ok(exact);
    }
    if same_handle_matches.len() == 1 {
        return Ok(same_handle_matches.remove(0));
    }
    Err(FileSkipReason::Denied)
}

/// Stable file handle identity string (`unix:<dev>:<ino>` on Unix).
#[must_use]
pub fn handle_identity(meta: &Metadata, fallback_path: &str) -> String {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let _ = fallback_path;
        format!("unix:{}:{}", meta.dev(), meta.ino())
    }
    #[cfg(not(unix))]
    {
        format!(
            "win:{}:{}:{}",
            fallback_path,
            meta.len(),
            metadata_mtime_ns(meta)
        )
    }
}

/// Extracts modification timestamp in UTC nanoseconds.
#[must_use]
pub fn metadata_mtime_ns(meta: &Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .and_then(|d| i64::try_from(d.as_nanos()).ok())
        .unwrap_or(0)
}

fn map_io_to_skip(err: std::io::Error) -> FileSkipReason {
    match err.kind() {
        std::io::ErrorKind::NotFound => FileSkipReason::Missing,
        _ => FileSkipReason::Denied,
    }
}
