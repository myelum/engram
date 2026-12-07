//! SQLite WAL sidecar retention (`INV-3e66e624`), close-lock fencing, and read-only
//! missing-sidecar checks.

use std::fs::{File, OpenOptions, TryLockError};
use std::io::ErrorKind;
use std::ops::{Deref, DerefMut};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use rusqlite::{Connection, OpenFlags};

use crate::contract::{DomainError, ErrorCode};
use crate::store::ledger_init::sidecar_path;
use crate::store::{open_lock_file, verify_private_path};

/// Suffix of the dedicated close-coordination lock beside each WAL database (`<db>.close.lock`).
const CLOSE_LOCK_SUFFIX: &str = ".close.lock";

/// Returns true when either `-wal` or `-shm` sidecar is missing beside `db`.
#[must_use]
pub fn has_missing_sidecars(db: &Path) -> bool {
    ["-wal", "-shm"]
        .iter()
        .any(|suffix| !sidecar_path(db, suffix).exists())
}

/// Path of the sidecar close-coordination lock for `db` (`<db>.close.lock`), preserving non-UTF-8
/// path bytes verbatim (`GM11`).
#[must_use]
pub(crate) fn sidecar_close_lock_path(db: &Path) -> PathBuf {
    sidecar_path(db, CLOSE_LOCK_SUFFIX)
}

/// Opens or creates `<db>.close.lock` with owner-only `0600` permissions (unlocked).
/// Every writable open prepares this file BEFORE opening SQLite so strict read-only opens can
/// coordinate with writable closes without creating any files.
pub(crate) fn ensure_sidecar_close_lock(db: &Path) -> Result<File, DomainError> {
    let lock_path = sidecar_close_lock_path(db);
    open_lock_file(&lock_path, false)
}

/// Shared flock guard on `<db>.close.lock` held by strict read-only opens from BEFORE checking
/// `has_missing_sidecars` until AFTER SQLite has established WAL/SHM coordination.
pub(crate) struct SidecarCloseReadGuard {
    _file: File,
}

/// Opens an existing `<db>.close.lock` read-only (never creating files) and acquires a shared
/// flock. Returns `Ok(None)` when `<db>.close.lock` does not exist so strict read-only callers
/// can fail closed without invoking SQLite.
pub(crate) fn acquire_sidecar_close_shared(
    db: &Path,
) -> Result<Option<SidecarCloseReadGuard>, DomainError> {
    let lock_path = sidecar_close_lock_path(db);
    let file = match OpenOptions::new().read(true).open(&lock_path) {
        Ok(f) => f,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(_) => {
            return Err(DomainError::new(
                ErrorCode::IoError,
                "failed opening sidecar close lock",
            ));
        }
    };
    verify_private_path(&lock_path, false)?;
    match file.try_lock_shared() {
        Ok(()) => {}
        Err(TryLockError::WouldBlock) => {
            #[cfg(test)]
            tests::notify_reader_blocked(db);
            file.lock_shared().map_err(|_| {
                DomainError::new(ErrorCode::Busy, "sidecar close lock is busy; retry shortly")
            })?;
        }
        Err(_) => {
            return Err(DomainError::new(
                ErrorCode::IoError,
                "failed acquiring shared sidecar close lock",
            ));
        }
    }
    Ok(Some(SidecarCloseReadGuard { _file: file }))
}

/// Actionable error when `<db>.close.lock` is absent during a strict read-only ledger open.
pub(crate) fn missing_close_lock_error() -> DomainError {
    DomainError::new(
        ErrorCode::IoError,
        "engram.db.close.lock is missing and read-only mode never creates it; \
         run one engram command with a writable data directory first",
    )
}

struct LockCloseOnDrop(Arc<File>);

impl Drop for LockCloseOnDrop {
    fn drop(&mut self) {
        let _ = self.0.lock();
    }
}

struct RestoreSidecarsOnDrop {
    db: PathBuf,
    lock_file: Arc<File>,
}

impl Drop for RestoreSidecarsOnDrop {
    fn drop(&mut self) {
        #[cfg(test)]
        tests::notify_writer_mid_close(&self.db);
        keep_sidecars(&self.db);
        let _ = self.lock_file.unlock();
    }
}

/// SQLite connection whose writable close is fenced under `<db>.close.lock` (`LOCK_EX`)
/// together with [`SidecarKeeper`] WAL sidecar restoration (`INV-3e66e624`).
///
/// Field drop order (Rust RFC 1857, top to bottom) guarantees:
/// 1. `LockCloseOnDrop` acquires `LOCK_EX` on `<db>.close.lock` (blocking concurrent strict
///    read-only opens while keeping the shared `Arc<File>` descriptor alive).
/// 2. `conn` closes (SQLite may unlink `-wal`/`-shm` if this was the last connection).
/// 3. `RestoreSidecarsOnDrop` restores `-wal`/`-shm` via `keep_sidecars` and then unlocks and
///    drops the last `Arc<File>` reference, releasing `LOCK_EX`.
pub(crate) struct SidecarConnection {
    _acquire_close_lock: Option<LockCloseOnDrop>,
    conn: Connection,
    _restore_sidecars: Option<RestoreSidecarsOnDrop>,
}

impl SidecarConnection {
    /// Wraps an already-opened read-only connection (no close lock or sidecar restoration).
    pub(crate) fn readonly(conn: Connection) -> Self {
        Self {
            _acquire_close_lock: None,
            conn,
            _restore_sidecars: None,
        }
    }

    /// Wraps an already-opened writable connection with its pre-opened `<db>.close.lock`.
    pub(crate) fn writable(conn: Connection, db: &Path, close_lock: File) -> Self {
        let shared = Arc::new(close_lock);
        Self {
            _acquire_close_lock: Some(LockCloseOnDrop(Arc::clone(&shared))),
            conn,
            _restore_sidecars: Some(RestoreSidecarsOnDrop {
                db: db.to_path_buf(),
                lock_file: shared,
            }),
        }
    }

    /// Prepares `<db>.close.lock` (`0600`) and opens a writable SQLite connection wrapped so every
    /// close path (normal drop, early `?`, unwind) restores WAL sidecars under `LOCK_EX`.
    pub(crate) fn open_writable(
        db: &Path,
        flags: OpenFlags,
        open_err_msg: &'static str,
    ) -> Result<Self, DomainError> {
        let close_lock = ensure_sidecar_close_lock(db)?;
        let conn = Connection::open_with_flags(db, flags)
            .map_err(|_| DomainError::new(ErrorCode::IoError, open_err_msg))?;
        Ok(Self::writable(conn, db, close_lock))
    }

    /// Opens a read-only or close-fenced writable SQLite connection depending on `read_only`.
    pub(crate) fn open_with_mode(
        db: &Path,
        read_only: bool,
        open_err_msg: &'static str,
    ) -> Result<Self, DomainError> {
        if read_only {
            let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
            let raw = Connection::open_with_flags(db, flags)
                .map_err(|_| DomainError::new(ErrorCode::IoError, open_err_msg))?;
            Ok(Self::readonly(raw))
        } else {
            let flags = OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX;
            Self::open_writable(db, flags, open_err_msg)
        }
    }
}

impl Deref for SidecarConnection {
    type Target = Connection;

    fn deref(&self) -> &Self::Target {
        &self.conn
    }
}

impl DerefMut for SidecarConnection {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.conn
    }
}

/// Encodes an absolute UTF-8 path as a SQLite `file:...?mode=ro&immutable=1` URI.
/// Returns `None` for non-UTF-8 or relative paths so callers can safely fall back.
#[must_use]
fn sqlite_immutable_uri(db: &Path) -> Option<String> {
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

/// Opens an unpublished private staged SQLite file exclusively owned under an exclusive lock
/// via `file:...?mode=ro&immutable=1` (never for live databases where concurrent writers may run).
pub(crate) fn open_staged_immutable_sqlite(db: &Path) -> Result<Connection, rusqlite::Error> {
    if let Some(uri) = sqlite_immutable_uri(db) {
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

#[cfg(test)]
#[allow(
    clippy::unwrap_used,
    clippy::expect_used,
    reason = "deterministic concurrent-close regression tests"
)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::fs;
    use std::sync::mpsc;

    use crate::store::cache::{CacheOpenResult, WorktreeCache};
    use crate::store::ledger::LedgerStore;
    use crate::store::{ProjectPaths, build_project_paths, compute_project_key, compute_root_id};

    type PathHook = Box<dyn FnOnce(&Path)>;

    thread_local! {
        static WRITER_MID_CLOSE_HOOK: RefCell<Option<PathHook>> = RefCell::new(None);
        static READER_BLOCKED_HOOK: RefCell<Option<PathHook>> = RefCell::new(None);
    }

    pub(super) fn notify_writer_mid_close(db: &Path) {
        if let Some(hook) = WRITER_MID_CLOSE_HOOK.with(|cell| cell.borrow_mut().take()) {
            hook(db);
        }
    }

    pub(super) fn notify_reader_blocked(db: &Path) {
        if let Some(hook) = READER_BLOCKED_HOOK.with(|cell| cell.borrow_mut().take()) {
            hook(db);
        }
    }

    fn set_writer_mid_close_hook(hook: impl FnOnce(&Path) + 'static) {
        WRITER_MID_CLOSE_HOOK.with(|cell| *cell.borrow_mut() = Some(Box::new(hook)));
    }

    fn set_reader_blocked_hook(hook: impl FnOnce(&Path) + 'static) {
        READER_BLOCKED_HOOK.with(|cell| *cell.borrow_mut() = Some(Box::new(hook)));
    }

    fn make_paths() -> (tempfile::TempDir, ProjectPaths) {
        let tmp = tempfile::TempDir::new().unwrap();
        let root = tmp.path().join("repo");
        let data = tmp.path().join("data");
        fs::create_dir_all(&root).unwrap();
        let root_canon = fs::canonicalize(&root).unwrap();
        let project_key = compute_project_key(None, &root_canon);
        let root_id = compute_root_id(&root_canon);
        let paths = build_project_paths(data, project_key, root_id, root_canon);
        let (_pid, _head, _created) =
            LedgerStore::init_or_register_root(&paths, 1_795_700_000).unwrap();
        (tmp, paths)
    }

    #[test]
    fn ledger_strict_readonly_waits_for_concurrent_last_writer_close_without_creating_sidecars() {
        let (_tmp, paths) = make_paths();
        let ledger_db = paths.ledger_db.clone();
        let (mid_close_tx, mid_close_rx) = mpsc::sync_channel::<()>(1);
        let (resume_writer_tx, resume_writer_rx) = mpsc::sync_channel::<()>(1);
        let (reader_blocked_tx, reader_blocked_rx) = mpsc::sync_channel::<()>(1);

        let writer_paths = paths.clone();
        let writer = std::thread::spawn(move || {
            let store = LedgerStore::open(writer_paths).unwrap();
            set_writer_mid_close_hook(move |db| {
                // Proves SQLite really deleted `-wal`/`-shm` when the last writer closed.
                assert!(
                    has_missing_sidecars(db),
                    "last writable close must have unlinked WAL sidecars before SidecarKeeper runs"
                );
                mid_close_tx.send(()).unwrap();
                resume_writer_rx.recv().unwrap();
            });
            drop(store);
        });

        // Deterministic rendezvous: writer is now mid-close with sidecars absent under LOCK_EX.
        mid_close_rx.recv().unwrap();
        assert!(has_missing_sidecars(&ledger_db));

        let reader_paths = paths.clone();
        let reader = std::thread::spawn(move || {
            set_reader_blocked_hook(move |_db| {
                reader_blocked_tx.send(()).unwrap();
            });
            let ro = LedgerStore::open_strict_read_only(reader_paths).unwrap();
            ro.head_hash().unwrap()
        });

        // Deterministic rendezvous: strict reader has hit LOCK_EX contention and blocked.
        reader_blocked_rx.recv().unwrap();
        assert!(
            has_missing_sidecars(&ledger_db),
            "blocked strict reader must not create WAL sidecars before writer restores them"
        );

        // Allow writer's SidecarKeeper to restore sidecars and release LOCK_EX.
        resume_writer_tx.send(()).unwrap();
        writer.join().unwrap();
        let head = reader.join().unwrap();
        assert_eq!(head.len(), 64);
        assert!(!has_missing_sidecars(&ledger_db));
    }

    #[test]
    fn cache_strict_readonly_waits_for_concurrent_last_writer_close_without_creating_sidecars() {
        let (_tmp, paths) = make_paths();
        let cache_db = paths.cache_db.clone();
        let init_cache =
            WorktreeCache::open_or_rebuild_quiesced(&cache_db, "proj", &paths.root_id).unwrap();
        assert!(matches!(init_cache, CacheOpenResult::Ready(_)));
        drop(init_cache);

        let (mid_close_tx, mid_close_rx) = mpsc::sync_channel::<()>(1);
        let (resume_writer_tx, resume_writer_rx) = mpsc::sync_channel::<()>(1);
        let (reader_blocked_tx, reader_blocked_rx) = mpsc::sync_channel::<()>(1);

        let w_db = cache_db.clone();
        let w_root = paths.root_id.clone();
        let writer = std::thread::spawn(move || {
            let CacheOpenResult::Ready(cache) =
                WorktreeCache::open_existing(&w_db, "proj", &w_root, false).unwrap()
            else {
                panic!("expected writable cache ready");
            };
            set_writer_mid_close_hook(move |db| {
                assert!(
                    has_missing_sidecars(db),
                    "last writable cache close must have unlinked WAL sidecars before restore"
                );
                mid_close_tx.send(()).unwrap();
                resume_writer_rx.recv().unwrap();
            });
            drop(cache);
        });

        mid_close_rx.recv().unwrap();
        assert!(has_missing_sidecars(&cache_db));

        let r_db = cache_db.clone();
        let r_root = paths.root_id.clone();
        let reader = std::thread::spawn(move || {
            set_reader_blocked_hook(move |_db| {
                reader_blocked_tx.send(()).unwrap();
            });
            let CacheOpenResult::Ready(cache) =
                WorktreeCache::open_strict_read_only(&r_db, "proj", &r_root).unwrap()
            else {
                panic!("expected strict read-only cache ready after writer restored sidecars");
            };
            cache.read_meta().unwrap().project_id
        });

        reader_blocked_rx.recv().unwrap();
        assert!(
            has_missing_sidecars(&cache_db),
            "blocked strict cache reader must not create WAL sidecars before writer restores them"
        );

        resume_writer_tx.send(()).unwrap();
        writer.join().unwrap();
        let project_id = reader.join().unwrap();
        assert_eq!(project_id, "proj");
        assert!(!has_missing_sidecars(&cache_db));
    }

    #[test]
    fn strict_readonly_fails_closed_when_crashed_writer_releases_lock_without_sidecars() {
        let (_tmp, paths) = make_paths();
        let init_cache =
            WorktreeCache::open_or_rebuild_quiesced(&paths.cache_db, "proj", &paths.root_id)
                .unwrap();
        drop(init_cache);

        // 1. Ledger: simulate writer dying while holding LOCK_EX after unlinking sidecars.
        let ledger_lock = ensure_sidecar_close_lock(&paths.ledger_db).unwrap();
        ledger_lock.lock().unwrap();
        for suffix in ["-wal", "-shm"] {
            let p = sidecar_path(&paths.ledger_db, suffix);
            if p.exists() {
                fs::remove_file(p).unwrap();
            }
        }
        let (lb_tx, lb_rx) = mpsc::sync_channel::<()>(1);
        let l_paths = paths.clone();
        let l_reader = std::thread::spawn(move || {
            set_reader_blocked_hook(move |_| lb_tx.send(()).unwrap());
            LedgerStore::open_strict_read_only(l_paths)
        });
        lb_rx.recv().unwrap();
        // Release LOCK_EX without restoring sidecars (simulates SIGKILL mid-close).
        drop(ledger_lock);
        let l_err = l_reader.join().unwrap().err().expect("must fail closed");
        assert_eq!(l_err.code, ErrorCode::IoError);
        assert!(
            !sidecar_path(&paths.ledger_db, "-wal").exists()
                && !sidecar_path(&paths.ledger_db, "-shm").exists(),
            "strict ledger reader must not recreate missing sidecars on writable dir"
        );

        // 2. Cache: same crash-mid-close simulation.
        let cache_lock = ensure_sidecar_close_lock(&paths.cache_db).unwrap();
        cache_lock.lock().unwrap();
        for suffix in ["-wal", "-shm"] {
            let p = sidecar_path(&paths.cache_db, suffix);
            if p.exists() {
                fs::remove_file(p).unwrap();
            }
        }
        let (cb_tx, cb_rx) = mpsc::sync_channel::<()>(1);
        let c_db = paths.cache_db.clone();
        let c_root = paths.root_id.clone();
        let c_reader = std::thread::spawn(move || {
            set_reader_blocked_hook(move |_| cb_tx.send(()).unwrap());
            WorktreeCache::open_strict_read_only(&c_db, "proj", &c_root).unwrap()
        });
        cb_rx.recv().unwrap();
        drop(cache_lock);
        assert!(matches!(
            c_reader.join().unwrap(),
            CacheOpenResult::Unreadable(_)
        ));
        assert!(
            !sidecar_path(&paths.cache_db, "-wal").exists()
                && !sidecar_path(&paths.cache_db, "-shm").exists(),
            "strict cache reader must not recreate missing sidecars on writable dir"
        );
    }

    #[test]
    fn strict_readonly_preserves_wal_coordination_when_writer_closes_after_open() {
        let (_tmp, paths) = make_paths();
        let init_cache =
            WorktreeCache::open_or_rebuild_quiesced(&paths.cache_db, "proj", &paths.root_id)
                .unwrap();
        drop(init_cache);

        let w_ledger = LedgerStore::open(paths.clone()).unwrap();
        let CacheOpenResult::Ready(w_cache) =
            WorktreeCache::open_existing(&paths.cache_db, "proj", &paths.root_id, false).unwrap()
        else {
            panic!("expected writable cache");
        };

        let ro_ledger = LedgerStore::open_strict_read_only(paths.clone()).unwrap();
        let CacheOpenResult::Ready(ro_cache) =
            WorktreeCache::open_strict_read_only(&paths.cache_db, "proj", &paths.root_id).unwrap()
        else {
            panic!("expected strict read-only cache");
        };

        // Both writers close while strict readers remain open; readers already hold SQLite WAL
        // coordination so sidecars stay intact and subsequent queries succeed cleanly.
        drop(w_ledger);
        drop(w_cache);
        assert!(!has_missing_sidecars(&paths.ledger_db));
        assert!(!has_missing_sidecars(&paths.cache_db));
        assert_eq!(ro_ledger.head_hash().unwrap().len(), 64);
        assert_eq!(ro_cache.read_meta().unwrap().project_id, "proj");
        drop(ro_ledger);
        drop(ro_cache);
        assert!(!has_missing_sidecars(&paths.ledger_db));
        assert!(!has_missing_sidecars(&paths.cache_db));
    }
}
