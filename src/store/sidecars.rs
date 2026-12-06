//! SQLite WAL sidecar retention (`INV-3e66e624`) and read-only missing-sidecar checks.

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
