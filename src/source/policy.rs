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

/// Evaluates repository `.gitignore` and `.git/info/exclude` rules along `rel_path` so direct
/// path-scoped reads enforce the exact same ignore policy as discovery (`ARCHITECTURE.md:150, 176`).
#[must_use]
pub fn is_ignored_by_repo_policy(
    root: &Path,
    git_common_dir: Option<&Path>,
    rel_path: &str,
) -> bool {
    if is_excluded_relative_path(rel_path) {
        return true;
    }
    let target = root.join(rel_path);
    let mut ignored = false;

    if let Some(common) = git_common_dir {
        let info_exclude = common.join("info").join("exclude");
        if info_exclude.is_file()
            && let Some(matcher) = build_gitignore(root, &info_exclude)
        {
            apply_match(
                &mut ignored,
                matcher.matched_path_or_any_parents(&target, false),
            );
        }
    }

    let mut cur = root.to_path_buf();
    let components: Vec<&str> = rel_path.split('/').collect();
    for depth in 0..components.len() {
        if depth > 0 {
            cur.push(components[depth - 1]);
        }
        let gi_path = cur.join(".gitignore");
        if gi_path.is_file()
            && let Some(matcher) = build_gitignore(&cur, &gi_path)
        {
            apply_match(
                &mut ignored,
                matcher.matched_path_or_any_parents(&target, false),
            );
        }
    }
    ignored
}

fn apply_match(ignored: &mut bool, m: ignore::Match<&ignore::gitignore::Glob>) {
    match m {
        ignore::Match::Ignore(_) => *ignored = true,
        ignore::Match::Whitelist(_) => *ignored = false,
        ignore::Match::None => {}
    }
}

fn build_gitignore(base_dir: &Path, ignore_file: &Path) -> Option<Gitignore> {
    let mut builder = GitignoreBuilder::new(base_dir);
    let _ = builder.add(ignore_file);
    builder.build().ok()
}
