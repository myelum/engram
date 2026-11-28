//! Source eligibility policy: supported extensions, non-overridable VCS/secret/build exclusions,
//! and uniform `.gitignore` / `.git/info/exclude` matching (`ARCHITECTURE.md:150, 176`).

use std::path::Path;

use ignore::gitignore::{Gitignore, GitignoreBuilder};

use crate::contract::detect_secret;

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

/// Non-overridable excluded directory component names.
pub(crate) const EXCLUDED_DIRS: &[&str] = &[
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

/// Evaluates repository `.gitignore` and `.git/info/exclude` rules top-down along `rel_path`
/// with Git excluded-parent semantics, no-follow reads, and fail-closed error handling so direct
/// reads and discovery agree identically (`ARCHITECTURE.md:150, 159, 176`).
#[must_use]
pub fn is_ignored_by_repo_policy(
    root: &Path,
    git_common_dir: Option<&Path>,
    rel_path: &str,
) -> bool {
    if is_excluded_relative_path(rel_path) {
        return true;
    }
    let mut active_matchers: Vec<Gitignore> = Vec::new();
    if let Some(common) = git_common_dir {
        match load_optional_gitignore(root, &common.join("info").join("exclude")) {
            Ok(Some(m)) => active_matchers.push(m),
            Ok(None) => {}
            Err(()) => return true,
        }
    }

    let components: Vec<&str> = rel_path.split('/').collect();
    let mut cur_dir = root.to_path_buf();
    for (idx, comp) in components.iter().enumerate() {
        // Load `.gitignore` at this directory level BEFORE testing `comp`.
        match load_optional_gitignore(&cur_dir, &cur_dir.join(".gitignore")) {
            Ok(Some(m)) => active_matchers.push(m),
            Ok(None) => {}
            Err(()) => return true,
        }
        cur_dir.push(comp);
        let is_dir = idx + 1 < components.len();
        let mut ignored = false;
        for m in &active_matchers {
            apply_match(&mut ignored, m.matched(&cur_dir, is_dir));
        }
        if ignored {
            // Git excluded-parent semantics: once a parent directory is ignored, a nested
            // `.gitignore` inside it cannot re-include descendants.
            return true;
        }
        if is_dir {
            // Refuse symlinked or non-directory intermediate components before descending to nested `.gitignore`.
            match std::fs::symlink_metadata(&cur_dir) {
                Ok(m) if !m.file_type().is_symlink() && m.is_dir() => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return false,
                _ => return true,
            }
        }
    }
    false
}

fn apply_match(ignored: &mut bool, m: ignore::Match<&ignore::gitignore::Glob>) {
    match m {
        ignore::Match::Ignore(_) => *ignored = true,
        ignore::Match::Whitelist(_) => *ignored = false,
        ignore::Match::None => {}
    }
}

/// Loads a `.gitignore` / `info/exclude` file without following symlinks; returns `Ok(None)` if
/// absent and `Err(())` (fail closed!) if symlinked, unreadable, or malformed.
fn load_optional_gitignore(base_dir: &Path, ignore_file: &Path) -> Result<Option<Gitignore>, ()> {
    let meta = match std::fs::symlink_metadata(ignore_file) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(()),
    };
    if meta.file_type().is_symlink() || !meta.is_file() || meta.len() > 262_144 {
        return Err(());
    }
    let content = read_nofollow_text(ignore_file)?;
    let mut builder = GitignoreBuilder::new(base_dir);
    for line in content.lines() {
        if builder.add_line(None, line).is_err() {
            return Err(());
        }
    }
    builder.build().map(Some).map_err(|_| ())
}

fn read_nofollow_text(path: &Path) -> Result<String, ()> {
    #[cfg(unix)]
    {
        use rustix::fs::{FileType, Mode, OFlags, fstat, open};
        use std::io::Read;
        let fd = open(
            path,
            OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC,
            Mode::empty(),
        )
        .map_err(|_| ())?;
        let st = fstat(&fd).map_err(|_| ())?;
        if FileType::from_raw_mode(st.st_mode) != FileType::RegularFile {
            return Err(());
        }
        let mut buf = String::new();
        std::fs::File::from(fd)
            .take(262_145)
            .read_to_string(&mut buf)
            .map_err(|_| ())?;
        Ok(buf)
    }
    #[cfg(not(unix))]
    {
        std::fs::read_to_string(path).map_err(|_| ())
    }
}
