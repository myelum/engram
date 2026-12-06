//! SQLite WAL sidecar retention (`INV-3e66e624`) and strict zero-write read-only open helpers.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{Connection, OpenFlags};

use crate::contract::{DomainError, ErrorCode};
use crate::store::ledger_init::sidecar_path;

/// Returns true when either `-wal` or `-shm` sidecar is missing beside `db`.
#[must_use]
pub fn has_missing_sidecars(db: &Path) -> bool {
    ["-wal", "-shm"]
        .iter()
        .any(|suffix| !sidecar_path(db, suffix).exists())
}

/// Returns true when the `-wal` sidecar for `db` is absent or has length 0 bytes (meaning the
/// database is cleanly checkpointed and has no unmerged WAL frames).
#[must_use]
pub(crate) fn is_wal_empty_or_absent(db: &Path) -> bool {
    let wal = sidecar_path(db, "-wal");
    match fs::symlink_metadata(&wal) {
        Err(e) if e.kind() == ErrorKind::NotFound => true,
        Ok(meta) => meta.is_file() && meta.len() == 0,
        Err(_) => false,
    }
}

/// Encodes an absolute UTF-8 path as a SQLite `file:...?mode=ro&immutable=1` URI.
/// Returns `None` for non-UTF-8 or relative paths so callers can safely fall back.
#[must_use]
pub(crate) fn sqlite_immutable_uri(db: &Path) -> Option<String> {
    if !db.is_absolute() {
        return None;
    }
    let raw = db.to_str()?;
    let mut encoded = String::with_capacity(raw.len() + 32);
    encoded.push_str("file:");
    #[cfg(windows)]
    if !raw.starts_with('/') {
        encoded.push('/');
    }
    for ch in raw.chars() {
        match ch {
            '%' => encoded.push_str("%25"),
            '?' => encoded.push_str("%3F"),
            '#' => encoded.push_str("%23"),
            #[cfg(windows)]
            '\\' => encoded.push('/'),
            other => encoded.push(other),
        }
    }
    encoded.push_str("?mode=ro&immutable=1");
    Some(encoded)
}

/// Returns true when `open_strict_readonly_sqlite` can read `db` via `immutable=1` without
/// touching or creating `-wal`/`-shm` sidecars.
#[must_use]
pub fn can_open_strict_immutable(db: &Path) -> bool {
    is_wal_empty_or_absent(db) && sqlite_immutable_uri(db).is_some()
}

/// Opens a SQLite DB strictly read-only:
/// - When `-wal` is absent or 0 bytes (cleanly checkpointed), opens via SQLite URI
///   `file:...?mode=ro&immutable=1` so zero `-wal`/`-shm` files are created or touched.
/// - When `-wal` is non-empty, opens with `SQLITE_OPEN_READ_ONLY` so live WAL frames are read.
pub(crate) fn open_strict_readonly_sqlite(db: &Path) -> Result<Connection, rusqlite::Error> {
    if is_wal_empty_or_absent(db)
        && let Some(uri) = sqlite_immutable_uri(db)
    {
        return Connection::open_with_flags(
            uri,
            OpenFlags::SQLITE_OPEN_READ_ONLY
                | OpenFlags::SQLITE_OPEN_URI
                | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        );
    }
    Connection::open_with_flags(
        db,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
}

/// SQLite deletes `-wal`/`-shm` on the last writable close, and a read-only data directory cannot
/// create them again. One read-only open, read and close brings them back and never removes them.
/// Call it after the writable close, under the database's lock. Best effort: errors are ignored.
pub(crate) fn keep_sidecars(db: &Path) {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let _ = Connection::open_with_flags(db, flags).and_then(|ro| {
        ro.busy_timeout(Duration::from_millis(250))?;
        ro.query_row("SELECT count(*) FROM sqlite_schema", [], |_| Ok(()))
    });
}

/// Runs [`keep_sidecars`] on drop. Declare it before the writable connection (locals drop in
/// reverse order) and after the lock guard. Used for `engram.db`, `cache.db`, and `telemetry.db`.
pub(crate) struct SidecarKeeper(PathBuf);

impl SidecarKeeper {
    pub(crate) fn new(db: &Path) -> Self {
        Self(db.to_path_buf())
    }
}

impl Drop for SidecarKeeper {
    fn drop(&mut self) {
        keep_sidecars(&self.0);
    }
}

/// Actionable error when a strict read-only open cannot proceed without creating WAL sidecars.
pub(crate) fn missing_sidecars_error() -> DomainError {
    DomainError::new(
        ErrorCode::IoError,
        "engram.db WAL sidecars (-wal/-shm) are missing and a read-only data directory cannot \
         create them; run `engram --read-only status` once with a writable data directory",
    )
}

/// SQLite cannot read a WAL-mode ledger read-only when `-wal`/`-shm` are absent and the
/// directory refuses to create them; replace the generic I/O error with that cause.
pub(crate) fn explain_missing_sidecars(
    err: DomainError,
    read_only: bool,
    db: &Path,
) -> DomainError {
    if !read_only || err.code != ErrorCode::IoError || !has_missing_sidecars(db) {
        return err;
    }
    missing_sidecars_error()
}
