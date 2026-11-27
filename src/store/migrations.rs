//! Embedded versioned SQL migrations, checksums, online backup, safe restore, and `migrate`.

use std::fs;
use std::path::Path;
use std::time::Duration;

use rusqlite::backup::Backup;
use rusqlite::{Connection, OpenFlags, params};
use sha2::{Digest, Sha256};

use crate::contract::{DomainError, ErrorCode};
use crate::store::{
    MaintenanceLockGuard, ensure_private_dir, set_private_file_mode, sync_dir, verify_private_path,
};

/// SQLite `PRAGMA application_id` identifying an authoritative `engram.db` ledger (`"ENGR"`).
pub const LEDGER_APPLICATION_ID: i32 = 0x454E_4752;

/// Current supported ledger schema `PRAGMA user_version`.
pub const LEDGER_USER_VERSION: i32 = 1;

/// One embedded SQL schema migration.
pub struct Migration {
    pub version: i32,
    pub sql: &'static str,
}

/// Ordered embedded migrations for `engram.db`.
pub const LEDGER_MIGRATIONS: &[Migration] = &[Migration {
    version: 1,
    sql: MIGRATION_V1_SQL,
}];

const MIGRATION_V1_SQL: &str = r#"
CREATE TABLE schema_migrations (
    version INTEGER PRIMARY KEY,
    checksum BLOB NOT NULL,
    applied_at INTEGER NOT NULL
) STRICT;

CREATE TABLE project (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    project_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    storage_cap_bytes INTEGER NOT NULL
) STRICT;

CREATE TABLE roots (
    root_id TEXT PRIMARY KEY,
    root_path TEXT NOT NULL UNIQUE,
    fs_identity TEXT NOT NULL,
    registered_at INTEGER NOT NULL
) STRICT;

CREATE TABLE memory_text (
    text_id INTEGER PRIMARY KEY,
    text_hash BLOB NOT NULL UNIQUE,
    text TEXT NOT NULL
) STRICT;

CREATE VIRTUAL TABLE memory_fts USING fts5(
    text,
    content='memory_text',
    content_rowid='text_id',
    tokenize='unicode61'
);

CREATE TRIGGER memory_text_ai AFTER INSERT ON memory_text BEGIN
    INSERT INTO memory_fts(rowid, text) VALUES (new.text_id, new.text);
END;

CREATE TABLE memory_rev (
    rev BLOB PRIMARY KEY,
    logical_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    text_id INTEGER NOT NULL REFERENCES memory_text(text_id),
    story TEXT,
    archived INTEGER NOT NULL CHECK (archived IN (0, 1)),
    pinned INTEGER NOT NULL CHECK (pinned IN (0, 1)),
    last_touch INTEGER NOT NULL,
    origin TEXT NOT NULL,
    verification_status TEXT NOT NULL,
    evidence_path TEXT,
    evidence_symbol TEXT,
    evidence_blob TEXT,
    supersedes_json TEXT NOT NULL,
    contradicts_json TEXT NOT NULL
) STRICT;

CREATE INDEX idx_memory_rev_text_id ON memory_rev(text_id);

CREATE TABLE ticket_rev (
    rev BLOB PRIMARY KEY,
    logical_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    epic TEXT,
    title TEXT NOT NULL,
    priority INTEGER,
    owner TEXT,
    acceptance TEXT,
    status TEXT
) STRICT;

CREATE TABLE active_memory_set_roots (
    root_hash BLOB PRIMARY KEY,
    buckets BLOB NOT NULL CHECK (length(buckets) = 1024)
) STRICT;

CREATE TABLE active_memory_buckets (
    bucket_hash BLOB PRIMARY KEY,
    bucket_idx INTEGER NOT NULL CHECK (bucket_idx BETWEEN 0 AND 31)
) STRICT;

CREATE TABLE active_memory_bucket_members (
    bucket_hash BLOB NOT NULL REFERENCES active_memory_buckets(bucket_hash),
    logical_id TEXT NOT NULL,
    rev BLOB NOT NULL REFERENCES memory_rev(rev),
    PRIMARY KEY (bucket_hash, logical_id)
) STRICT;

CREATE TABLE archived_memory_set_roots (
    root_hash BLOB PRIMARY KEY,
    buckets BLOB NOT NULL CHECK (length(buckets) = 1024)
) STRICT;

CREATE TABLE archived_memory_buckets (
    bucket_hash BLOB PRIMARY KEY,
    bucket_idx INTEGER NOT NULL CHECK (bucket_idx BETWEEN 0 AND 31)
) STRICT;

CREATE TABLE archived_memory_bucket_members (
    bucket_hash BLOB NOT NULL REFERENCES archived_memory_buckets(bucket_hash),
    logical_id TEXT NOT NULL,
    rev BLOB NOT NULL REFERENCES memory_rev(rev),
    PRIMARY KEY (bucket_hash, logical_id)
) STRICT;

CREATE TABLE ticket_set_roots (
    root_hash BLOB PRIMARY KEY,
    buckets BLOB NOT NULL CHECK (length(buckets) = 1024)
) STRICT;

CREATE TABLE ticket_buckets (
    bucket_hash BLOB PRIMARY KEY,
    bucket_idx INTEGER NOT NULL CHECK (bucket_idx BETWEEN 0 AND 31)
) STRICT;

CREATE TABLE ticket_bucket_members (
    bucket_hash BLOB NOT NULL REFERENCES ticket_buckets(bucket_hash),
    logical_id TEXT NOT NULL,
    rev BLOB NOT NULL REFERENCES ticket_rev(rev),
    PRIMARY KEY (bucket_hash, logical_id)
) STRICT;

CREATE TABLE edge_set_roots (
    root_hash BLOB PRIMARY KEY,
    buckets BLOB NOT NULL CHECK (length(buckets) = 1024)
) STRICT;

CREATE TABLE edge_buckets (
    bucket_hash BLOB PRIMARY KEY,
    bucket_idx INTEGER NOT NULL CHECK (bucket_idx BETWEEN 0 AND 31)
) STRICT;

CREATE TABLE edge_bucket_members (
    bucket_hash BLOB NOT NULL REFERENCES edge_buckets(bucket_hash),
    story TEXT NOT NULL,
    requires TEXT NOT NULL,
    PRIMARY KEY (bucket_hash, story, requires)
) STRICT;

CREATE INDEX idx_edge_bucket_reverse ON edge_bucket_members(bucket_hash, requires, story);

CREATE TABLE blocked_stories (
    ticket_set BLOB NOT NULL REFERENCES ticket_set_roots(root_hash),
    edge_set BLOB NOT NULL REFERENCES edge_set_roots(root_hash),
    story TEXT NOT NULL,
    PRIMARY KEY (ticket_set, edge_set, story)
) STRICT;

CREATE TABLE archived_ticket_ids (
    logical_id TEXT PRIMARY KEY,
    first_archived_at INTEGER NOT NULL
) STRICT;

CREATE TABLE snapshots (
    hash BLOB PRIMARY KEY,
    seq INTEGER NOT NULL UNIQUE,
    parent BLOB REFERENCES snapshots(hash),
    restored_from BLOB REFERENCES snapshots(hash),
    at INTEGER NOT NULL,
    actor TEXT NOT NULL,
    message TEXT NOT NULL,
    active_memory_set BLOB NOT NULL REFERENCES active_memory_set_roots(root_hash),
    archived_memory_set BLOB NOT NULL REFERENCES archived_memory_set_roots(root_hash),
    ticket_set BLOB NOT NULL REFERENCES ticket_set_roots(root_hash),
    edge_set BLOB NOT NULL REFERENCES edge_set_roots(root_hash),
    changes_digest BLOB NOT NULL
) STRICT;

CREATE TABLE lease_state (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    current_epoch INTEGER NOT NULL
) STRICT;

CREATE TABLE activity_events (
    event_id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    at INTEGER NOT NULL,
    snapshot BLOB NOT NULL REFERENCES snapshots(hash),
    story TEXT,
    epoch INTEGER NOT NULL,
    claim_id INTEGER,
    run TEXT,
    turn TEXT,
    session TEXT,
    harness TEXT,
    model TEXT,
    worktree TEXT,
    expires_at INTEGER,
    request_id TEXT,
    request_digest BLOB
) STRICT;

CREATE INDEX idx_activity_story_event ON activity_events(story, event_id);
CREATE UNIQUE INDEX idx_activity_request_id
    ON activity_events(request_id) WHERE request_id IS NOT NULL;

CREATE TABLE claim_heads (
    epoch INTEGER NOT NULL,
    story TEXT NOT NULL,
    claim_id INTEGER NOT NULL REFERENCES activity_events(event_id),
    run TEXT NOT NULL,
    turn TEXT NOT NULL,
    session TEXT NOT NULL,
    harness TEXT NOT NULL,
    model TEXT NOT NULL,
    worktree TEXT NOT NULL,
    lease_mode TEXT NOT NULL,
    last_heartbeat_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    beat_seq INTEGER NOT NULL,
    last_beat_model TEXT,
    PRIMARY KEY (epoch, story)
) STRICT;

CREATE TABLE requests (
    request_id TEXT PRIMARY KEY,
    request_digest BLOB NOT NULL,
    op TEXT NOT NULL,
    result_snapshot BLOB REFERENCES snapshots(hash),
    released_event_id INTEGER REFERENCES activity_events(event_id),
    receipt_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
) STRICT;
"#;

/// Computes SHA-256 checksum for an embedded SQL migration script.
#[must_use]
pub fn migration_checksum(sql: &str) -> [u8; 32] {
    let out = Sha256::digest(sql.as_bytes());
    let mut bytes = [0u8; 32];
    bytes.copy_from_slice(&out);
    bytes
}

/// Applies common safety PRAGMAs on a ledger connection (`engram.db`).
pub fn configure_ledger_connection(conn: &Connection) -> Result<(), DomainError> {
    conn.busy_timeout(Duration::from_millis(250))
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed to set busy_timeout"))?;
    conn.execute_batch(
        "PRAGMA foreign_keys = ON;\
         PRAGMA journal_mode = WAL;\
         PRAGMA synchronous = FULL;\
         PRAGMA wal_autocheckpoint = 1000;",
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed to configure SQLite PRAGMAs"))?;
    Ok(())
}

/// Verifies `application_id`, `user_version`, FTS5 availability, `PRAGMA quick_check`,
/// and recorded migration checksums on every ledger open (`ARCHITECTURE.md:171`).
pub fn verify_ledger_on_open(conn: &Connection) -> Result<(), DomainError> {
    let app_id: i32 = conn
        .pragma_query_value(None, "application_id", |r| r.get(0))
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed reading application_id"))?;
    if app_id != LEDGER_APPLICATION_ID {
        return Err(DomainError::new(
            ErrorCode::Corrupt,
            "database application_id does not match engram ledger",
        ));
    }

    let user_ver: i32 = conn
        .pragma_query_value(None, "user_version", |r| r.get(0))
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed reading user_version"))?;
    if user_ver > LEDGER_USER_VERSION {
        return Err(DomainError::new(
            ErrorCode::UnsupportedVersion,
            format!(
                "ledger schema version {user_ver} is newer than supported {LEDGER_USER_VERSION}"
            ),
        ));
    }
    if user_ver < LEDGER_USER_VERSION {
        return Err(DomainError::new(
            ErrorCode::MigrationRequired,
            format!("ledger schema version {user_ver} requires `engram migrate`"),
        ));
    }

    let fts5_ok: i32 = conn
        .query_row("SELECT sqlite_compileoption_used('ENABLE_FTS5')", [], |r| {
            r.get(0)
        })
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "SQLite FTS5 probe failed"))?;
    if fts5_ok != 1 {
        return Err(DomainError::new(
            ErrorCode::InternalError,
            "bundled SQLite lacks FTS5 support",
        ));
    }

    run_quick_check(conn)?;
    verify_migration_checksums(conn)?;
    Ok(())
}

/// Runs `PRAGMA quick_check` and requires exactly one row `"ok"`.
pub fn run_quick_check(conn: &Connection) -> Result<(), DomainError> {
    let mut stmt = conn
        .prepare("PRAGMA quick_check")
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "quick_check prepare failed"))?;
    let rows: Vec<String> = stmt
        .query_map([], |r| r.get(0))
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "quick_check execution failed"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "quick_check row decode failed"))?;
    if rows.len() != 1 || rows[0] != "ok" {
        return Err(DomainError::new(
            ErrorCode::Corrupt,
            "SQLite quick_check detected ledger corruption",
        ));
    }
    Ok(())
}

/// Verifies every applied migration checksum in `schema_migrations` against embedded SQL.
pub fn verify_migration_checksums(conn: &Connection) -> Result<(), DomainError> {
    for mig in LEDGER_MIGRATIONS {
        let expected = migration_checksum(mig.sql);
        let stored: Vec<u8> = conn
            .query_row(
                "SELECT checksum FROM schema_migrations WHERE version = ?1",
                params![mig.version],
                |r| r.get(0),
            )
            .map_err(|_| {
                DomainError::new(
                    ErrorCode::Corrupt,
                    format!("missing schema_migrations row for version {}", mig.version),
                )
            })?;
        if stored.as_slice() != expected.as_slice() {
            return Err(DomainError::new(
                ErrorCode::Corrupt,
                format!(
                    "schema_migrations checksum mismatch at version {}",
                    mig.version
                ),
            ));
        }
    }
    Ok(())
}

/// Applies all embedded migrations transactionally during fresh `init` or operator `migrate`.
pub fn apply_pending_migrations(
    conn: &mut Connection,
    now_secs: i64,
) -> Result<usize, DomainError> {
    let current_ver: i32 = conn
        .pragma_query_value(None, "user_version", |r| r.get(0))
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed reading user_version"))?;
    if current_ver > LEDGER_USER_VERSION {
        return Err(DomainError::new(
            ErrorCode::UnsupportedVersion,
            "cannot migrate a database from a newer engram version",
        ));
    }
    let mut applied = 0usize;
    for mig in LEDGER_MIGRATIONS {
        if mig.version <= current_ver {
            continue;
        }
        let tx = conn
            .transaction()
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed starting migration tx"))?;
        tx.execute_batch(mig.sql)
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "migration SQL execution failed"))?;
        let checksum = migration_checksum(mig.sql);
        tx.execute(
            "INSERT INTO schema_migrations (version, checksum, applied_at) VALUES (?1, ?2, ?3)",
            params![mig.version, checksum.as_slice(), now_secs],
        )
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed recording migration row"))?;
        tx.pragma_update(None, "application_id", LEDGER_APPLICATION_ID)
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed setting application_id"))?;
        tx.pragma_update(None, "user_version", mig.version)
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed updating user_version"))?;
        tx.commit()
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed committing migration"))?;
        applied += 1;
    }
    Ok(applied)
}

/// Takes a consistent SQLite online backup of `engram.db` into a new private destination file.
/// Never copies a hot `.db` file directly; excludes all worktree `cache.db` files.
pub fn online_backup_ledger(src_conn: &Connection, dest_file: &Path) -> Result<(), DomainError> {
    if dest_file.exists() {
        return Err(DomainError::new(
            ErrorCode::Conflict,
            "backup destination already exists; refusing to overwrite",
        ));
    }
    let Some(parent) = dest_file.parent() else {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            "backup destination must have a parent directory",
        ));
    };
    ensure_private_dir(parent)?;

    let tmp_file = parent.join(format!(".engram-backup.tmp.{}", std::process::id()));
    if tmp_file.exists() {
        let _ = fs::remove_file(&tmp_file);
    }
    let mut dst_conn = Connection::open_with_flags(
        &tmp_file,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed opening temp backup file"))?;
    set_private_file_mode(&tmp_file)?;

    {
        let backup = Backup::new(src_conn, &mut dst_conn).map_err(|_| {
            DomainError::new(ErrorCode::IoError, "failed initializing SQLite backup")
        })?;
        backup
            .run_to_completion(128, Duration::from_millis(10), None)
            .map_err(|_| DomainError::new(ErrorCode::IoError, "SQLite online backup failed"))?;
    }
    drop(dst_conn);

    // Reopen and verify the backup before atomically renaming into place.
    let verify_conn = Connection::open_with_flags(
        &tmp_file,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| {
        DomainError::new(
            ErrorCode::Corrupt,
            "failed reopening backup for verification",
        )
    })?;
    verify_ledger_on_open(&verify_conn)?;
    drop(verify_conn);

    let f = fs::File::open(&tmp_file)
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed opening backup for fsync"))?;
    f.sync_all()
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed fsyncing backup"))?;
    drop(f);

    fs::rename(&tmp_file, dest_file).map_err(|_| {
        DomainError::new(
            ErrorCode::IoError,
            "failed moving verified backup into place",
        )
    })?;
    sync_dir(parent);
    Ok(())
}

/// Operator `migrate`: acquires exclusive maintenance lock, backs up the ledger, applies pending
/// migrations transactionally, and verifies invariants.
pub fn run_operator_migrate(
    ledger_db: &Path,
    lock_path: &Path,
    backup_dir: &Path,
    now_secs: i64,
) -> Result<(usize, String), DomainError> {
    let _guard = MaintenanceLockGuard::acquire_exclusive(lock_path)?;
    verify_private_path(ledger_db, false)?;
    ensure_private_dir(backup_dir)?;
    let backup_path = backup_dir.join(format!("pre-migrate-{now_secs}.db"));

    let mut conn = Connection::open_with_flags(
        ledger_db,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed opening ledger for migrate"))?;
    configure_ledger_connection(&conn)?;
    run_quick_check(&conn)?;

    online_backup_ledger(&conn, &backup_path)?;
    let applied = apply_pending_migrations(&mut conn, now_secs)?;
    verify_ledger_on_open(&conn)?;
    Ok((applied, backup_path.to_string_lossy().into_owned()))
}

/// Operator `restore`: validates a backup into a brand-new private project directory,
/// clears stale roots/claims, bumps the lease epoch so old claims never resurrect, and verifies.
pub fn run_operator_restore(
    backup_file: &Path,
    dest_project_dir: &Path,
    now_secs: i64,
) -> Result<i64, DomainError> {
    if !backup_file.exists() {
        return Err(DomainError::new(
            ErrorCode::NotFound,
            "backup file does not exist",
        ));
    }
    if dest_project_dir.exists() {
        return Err(DomainError::new(
            ErrorCode::Conflict,
            "restore destination already exists; restore only into a brand-new private directory",
        ));
    }
    // Validate backup first before creating destination.
    let src_conn = Connection::open_with_flags(
        backup_file,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed opening backup file"))?;
    verify_ledger_on_open(&src_conn)?;

    ensure_private_dir(dest_project_dir)?;
    let dest_db = dest_project_dir.join("engram.db");
    online_backup_ledger(&src_conn, &dest_db)?;
    drop(src_conn);

    // Open restored ledger, clear old worktree bindings/live claims, and start a fresh lease epoch.
    let mut conn = Connection::open_with_flags(
        &dest_db,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed opening restored ledger"))?;
    configure_ledger_connection(&conn)?;
    let tx = conn
        .transaction()
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed starting restore tx"))?;
    let old_epoch: i64 = tx
        .query_row(
            "SELECT current_epoch FROM lease_state WHERE singleton = 1",
            [],
            |r| r.get(0),
        )
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "missing lease_state row"))?;
    let new_epoch = old_epoch.saturating_add(1);
    tx.execute(
        "UPDATE lease_state SET current_epoch = ?1 WHERE singleton = 1",
        params![new_epoch],
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed advancing lease epoch"))?;
    tx.execute("DELETE FROM claim_heads", [])
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed clearing stale claim_heads"))?;
    tx.execute("DELETE FROM roots", [])
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed clearing old root bindings"))?;
    let head_hash: Vec<u8> = tx
        .query_row(
            "SELECT hash FROM snapshots ORDER BY seq DESC LIMIT 1",
            [],
            |r| r.get(0),
        )
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "restored ledger has no snapshots"))?;
    tx.execute(
        "INSERT INTO activity_events (kind, at, snapshot, epoch) VALUES ('rollback', ?1, ?2, ?3)",
        params![now_secs, head_hash, new_epoch],
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed recording restore epoch event"))?;
    tx.commit()
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed committing restore state"))?;
    verify_ledger_on_open(&conn)?;
    Ok(new_epoch)
}
