//! Authoritative ledger store (`engram.db`): crash-atomic init, verified open, clock-in-tx
//! write runner, commit, rollback, and online backup.

use std::fs;
use std::path::Path;
use std::thread;
use std::time::{Duration, Instant};

use rusqlite::{
    Connection, OpenFlags, OptionalExtension, Transaction, TransactionBehavior, params,
};
use uuid::Uuid;

use crate::contract::{
    CommitArgs, DomainError, EffectiveBudget, EnvelopeOk, ErrorCode, ErrorDetails, RollbackArgs,
    WIRE_VERSION, detect_secret, encode_envelope_with_lf, fits,
};
use crate::core::ledger::{
    SnapshotPreimage, hash_changes, hash_commit_request, hash_rollback_request, hash_snapshot,
};
use crate::store::cache::is_sqlite_busy;
use crate::store::ledger_sets::{blob_to_hash, seed_empty_sets};
use crate::store::ledger_tx::{execute_commit_tx, execute_rollback_tx, insert_snapshot_row};
use crate::store::migrations::{
    apply_pending_migrations, configure_ledger_connection, online_backup_ledger,
    verify_ledger_on_open,
};
use crate::store::{
    DEFAULT_LEDGER_STORAGE_CAP_BYTES, MaintenanceLockGuard, ProjectPaths, RegisteredRootEntry,
    STORAGE_CAP_WAL_RESERVE_BYTES, ensure_private_dir, file_size_or_zero, is_sqlite_disk_full,
    open_private_file_create, path_fs_identity, publish_file_no_clobber, sync_dir,
    update_root_registry, verify_db_and_sidecars, verify_private_path,
};

/// Metadata for one snapshot row loaded from `snapshots`.
#[derive(Debug, Clone)]
pub struct SnapshotHeader {
    pub hash: [u8; 32],
    pub seq: i64,
    pub parent: Option<[u8; 32]>,
    pub restored_from: Option<[u8; 32]>,
    pub at: i64,
    pub actor: String,
    pub message: String,
    pub active_memory_set: [u8; 32],
    pub archived_memory_set: [u8; 32],
    pub ticket_set: [u8; 32],
    pub edge_set: [u8; 32],
    pub changes_digest: [u8; 32],
}

/// Verified handle to one project's authoritative `engram.db` ledger.
pub struct LedgerStore {
    pub(crate) conn: Connection,
    pub(crate) paths: ProjectPaths,
    pub(crate) project_id: String,
    _lock: MaintenanceLockGuard,
}

impl LedgerStore {
    /// Operator `init --root DIR`: crash-atomically creates `engram.db` if absent and registers
    /// the trusted root in both SQLite and the lock-serialized global `roots.json`.
    pub fn init_or_register_root(
        paths: &ProjectPaths,
        now_secs: i64,
    ) -> Result<(String, String, bool), DomainError> {
        let root_str = paths.root_path.to_string_lossy().into_owned();
        if detect_secret(&root_str).is_some() {
            return Err(DomainError::new(
                ErrorCode::SecretBlocked,
                "root path rejected by secret screening",
            ));
        }
        ensure_private_dir(&paths.data_dir)?;
        ensure_private_dir(&paths.data_dir.join("projects"))?;
        ensure_private_dir(&paths.project_dir)?;
        let _lock = MaintenanceLockGuard::acquire_shared(&paths.maintenance_lock)?;

        let mut created = false;
        if !paths.ledger_db.exists() {
            created = stage_and_publish_genesis_db(&paths.project_dir, &paths.ledger_db, now_secs)?;
        }

        verify_db_and_sidecars(&paths.ledger_db)?;
        let mut conn = Connection::open_with_flags(
            &paths.ledger_db,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed opening engram.db for init"))?;
        configure_ledger_connection(&conn)?;
        verify_ledger_on_open(&conn)?;

        let fs_id = path_fs_identity(&paths.root_path)?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed starting root init tx"))?;
        tx.execute(
            "INSERT INTO roots (root_id, root_path, fs_identity, registered_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(root_id) DO UPDATE SET
                root_path = excluded.root_path,
                fs_identity = excluded.fs_identity,
                registered_at = excluded.registered_at",
            params![paths.root_id, root_str, fs_id, now_secs],
        )
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed registering root in ledger"))?;
        let project_id: String = tx
            .query_row(
                "SELECT project_id FROM project WHERE singleton = 1",
                [],
                |r| r.get(0),
            )
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "missing project singleton"))?;
        let head_bytes: Vec<u8> = tx
            .query_row(
                "SELECT hash FROM snapshots ORDER BY seq DESC LIMIT 1",
                [],
                |r| r.get(0),
            )
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "missing head snapshot"))?;
        tx.commit()
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed committing root init"))?;

        update_root_registry(&paths.data_dir, |reg| {
            reg.roots.insert(
                root_str,
                RegisteredRootEntry {
                    project_key: paths.project_key.clone(),
                    root_id: paths.root_id.clone(),
                    fs_identity: fs_id,
                },
            );
        })?;

        Ok((project_id, hex::encode(head_bytes), created))
    }

    /// Opens an existing `engram.db`, checking permissions, sidecars, maintenance lock, schema
    /// version, `PRAGMA quick_check`, root registration, and project identity (`ARCHITECTURE.md:171`).
    pub fn open(paths: ProjectPaths) -> Result<Self, DomainError> {
        verify_private_path(&paths.project_dir, true)?;
        verify_db_and_sidecars(&paths.ledger_db)?;
        let lock = MaintenanceLockGuard::acquire_shared(&paths.maintenance_lock)?;

        let conn = Connection::open_with_flags(
            &paths.ledger_db,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed opening engram.db"))?;
        configure_ledger_connection(&conn)?;
        verify_ledger_on_open(&conn)?;

        let project_id: String = conn
            .query_row(
                "SELECT project_id FROM project WHERE singleton = 1",
                [],
                |r| r.get(0),
            )
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "missing project singleton"))?;

        let stored_fs_id: Option<String> = conn
            .query_row(
                "SELECT fs_identity FROM roots WHERE root_id = ?1",
                params![paths.root_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed reading roots row"))?;
        let current_fs_id = path_fs_identity(&paths.root_path)?;
        if stored_fs_id.as_deref() != Some(current_fs_id.as_str()) {
            return Err(DomainError::new(
                ErrorCode::UnregisteredRoot,
                "worktree root is not registered in this ledger; run `engram init`",
            ));
        }

        Ok(Self {
            conn,
            paths,
            project_id,
            _lock: lock,
        })
    }

    /// Project UUID string.
    #[must_use]
    pub fn project_id(&self) -> &str {
        &self.project_id
    }

    /// Project filesystem paths.
    #[must_use]
    pub fn paths(&self) -> &ProjectPaths {
        &self.paths
    }

    /// Checks whether a request ID already committed and returns its stored receipt if matching.
    pub fn probe_committed_receipt(
        &self,
        request_id: &str,
        expected_digest: &[u8; 32],
        budget: EffectiveBudget,
    ) -> Result<Option<String>, DomainError> {
        let Some(receipt) = lookup_request_receipt(&self.conn, request_id, expected_digest)? else {
            return Ok(None);
        };
        Ok(Some(verify_receipt_fits(&receipt, budget)?))
    }

    /// Executes an idempotent write transaction with up to 3 bounded retries within 1 s,
    /// sampling `clock_fn()` strictly AFTER each `BEGIN IMMEDIATE` acquires the writer lock.
    pub(crate) fn run_write_tx<T, F, C>(
        &mut self,
        clock_fn: C,
        mut body: F,
    ) -> Result<T, DomainError>
    where
        C: Fn() -> i64,
        F: FnMut(&Transaction<'_>, i64) -> Result<T, DomainError>,
    {
        let start = Instant::now();
        let backoffs_ms = [15u64, 45, 120];
        let mut attempt = 0usize;
        loop {
            match self.try_one_write_tx(&clock_fn, &mut body) {
                Ok(val) => return Ok(val),
                Err(err) if err.code == ErrorCode::Busy && attempt < backoffs_ms.len() => {
                    sleep_with_deadline(backoffs_ms[attempt], start)?;
                    attempt += 1;
                }
                Err(err) => return Err(err),
            }
        }
    }

    fn try_one_write_tx<T, F, C>(&mut self, clock_fn: &C, body: &mut F) -> Result<T, DomainError>
    where
        C: Fn() -> i64,
        F: FnMut(&Transaction<'_>, i64) -> Result<T, DomainError>,
    {
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(map_sqlite_write_err)?;
        let locked_now = clock_fn();
        let val = body(&tx, locked_now)?;
        tx.commit().map_err(map_sqlite_write_err)?;
        Ok(val)
    }

    /// Atomic `commit` sampling UTC time inside `BEGIN IMMEDIATE` (`ARCHITECTURE.md:55, 115`).
    pub fn commit(
        &mut self,
        args: &CommitArgs,
        clock_fn: &dyn Fn() -> i64,
        budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        let actor = args.actor.as_deref().unwrap_or("agent").to_owned();
        let req_digest = hash_commit_request(args, &actor);
        let project_id = self.project_id.clone();
        let ledger_path = self.paths.ledger_db.clone();
        self.run_write_tx(clock_fn, |tx, now_secs| {
            execute_commit_tx(
                tx,
                args,
                &actor,
                &req_digest,
                &project_id,
                &ledger_path,
                now_secs,
                budget,
            )
        })
    }

    /// Appends a rollback snapshot copying `target`'s four set IDs, advances the lease epoch,
    /// clears live claims, and emits one `rollback` activity event (`ARCHITECTURE.md:103, 113`).
    pub fn rollback(
        &mut self,
        args: &RollbackArgs,
        clock_fn: &dyn Fn() -> i64,
        budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        let actor = args.actor.as_deref().unwrap_or("agent").to_owned();
        let req_digest = hash_rollback_request(args, &actor);
        let project_id = self.project_id.clone();
        let ledger_path = self.paths.ledger_db.clone();
        let target_hash = decode_hex_hash(&args.target)?;
        self.run_write_tx(clock_fn, |tx, now_secs| {
            execute_rollback_tx(
                tx,
                args,
                &actor,
                &req_digest,
                &project_id,
                &ledger_path,
                &target_hash,
                now_secs,
                budget,
            )
        })
    }

    /// Operator `backup`: consistent SQLite online backup of `engram.db` only.
    pub fn backup(&self, dest: &Path) -> Result<(), DomainError> {
        online_backup_ledger(&self.conn, dest)
    }
}

fn stage_and_publish_genesis_db(
    project_dir: &Path,
    ledger_db: &Path,
    now_secs: i64,
) -> Result<bool, DomainError> {
    let staged = project_dir.join(format!(".engram-init-{}.db", Uuid::new_v4()));
    let _f = open_private_file_create(&staged, true)?;
    drop(_f);
    let init_res = (|| -> Result<(), DomainError> {
        let mut conn = Connection::open_with_flags(
            &staged,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed opening staged init DB"))?;
        configure_ledger_connection(&conn)?;
        apply_pending_migrations(&mut conn, now_secs)?;
        let project_id = Uuid::new_v4().hyphenated().to_string();
        seed_genesis_project(&mut conn, &project_id, now_secs)?;
        let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        verify_ledger_on_open(&conn)?;
        Ok(())
    })();
    for suffix in ["-wal", "-shm"] {
        let p = Path::new(&format!("{}{}", staged.to_string_lossy(), suffix)).to_path_buf();
        let _ = fs::remove_file(&p);
    }
    if let Err(err) = init_res {
        let _ = fs::remove_file(&staged);
        return Err(err);
    }
    if let Ok(f) = fs::File::open(&staged) {
        let _ = f.sync_all();
    }
    match publish_file_no_clobber(&staged, ledger_db) {
        Ok(()) => {
            sync_dir(project_dir);
            Ok(true)
        }
        Err(e) if e.code == ErrorCode::Conflict => {
            let _ = fs::remove_file(&staged);
            Ok(false)
        }
        Err(e) => {
            let _ = fs::remove_file(&staged);
            Err(e)
        }
    }
}

fn seed_genesis_project(
    conn: &mut Connection,
    project_id: &str,
    now_secs: i64,
) -> Result<(), DomainError> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed starting genesis tx"))?;
    tx.execute(
        "INSERT INTO project (singleton, project_id, created_at, storage_cap_bytes) VALUES (1, ?1, ?2, ?3)",
        params![project_id, now_secs, DEFAULT_LEDGER_STORAGE_CAP_BYTES as i64],
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed inserting project row"))?;
    tx.execute(
        "INSERT INTO lease_state (singleton, current_epoch) VALUES (1, 1)",
        [],
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed inserting lease_state"))?;

    let (active_root, archived_root, ticket_root, edge_root) = seed_empty_sets(&tx)?;
    let changes_digest = hash_changes(&[]);
    let genesis_hash = hash_snapshot(&SnapshotPreimage {
        project_id: project_id.to_owned(),
        seq: 0,
        parent: None,
        restored_from: None,
        active_memory_set: active_root,
        archived_memory_set: archived_root,
        ticket_set: ticket_root,
        edge_set: edge_root,
        changes_digest,
        message: "genesis".to_owned(),
        actor: "system".to_owned(),
        at: now_secs,
    });
    insert_snapshot_row(
        &tx,
        &genesis_hash,
        0,
        None,
        None,
        now_secs,
        "system",
        "genesis",
        (&active_root, &archived_root, &ticket_root, &edge_root),
        &changes_digest,
    )?;
    tx.commit()
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed committing genesis"))?;
    Ok(())
}

/// Loads HEAD snapshot header (`ORDER BY seq DESC LIMIT 1`).
pub fn load_head_snapshot_tx(conn: &Connection) -> Result<SnapshotHeader, DomainError> {
    conn.query_row(
        "SELECT hash, seq, parent, restored_from, at, actor, message,
                active_memory_set, archived_memory_set, ticket_set, edge_set, changes_digest
         FROM snapshots ORDER BY seq DESC LIMIT 1",
        [],
        decode_snapshot_header_row,
    )
    .map_err(|_| DomainError::new(ErrorCode::Corrupt, "ledger contains no snapshots"))?
}

/// Loads one snapshot header by 32-byte hash.
pub fn load_snapshot_by_hash_tx(
    conn: &Connection,
    hash: &[u8; 32],
) -> Result<Option<SnapshotHeader>, DomainError> {
    conn.query_row(
        "SELECT hash, seq, parent, restored_from, at, actor, message,
                active_memory_set, archived_memory_set, ticket_set, edge_set, changes_digest
         FROM snapshots WHERE hash = ?1",
        params![hash.as_slice()],
        decode_snapshot_header_row,
    )
    .optional()
    .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed reading snapshot"))?
    .transpose()
}

/// Decodes one row from `snapshots` into a `SnapshotHeader`.
pub fn decode_snapshot_header_row(
    r: &rusqlite::Row<'_>,
) -> rusqlite::Result<Result<SnapshotHeader, DomainError>> {
    let hash_b: Vec<u8> = r.get(0)?;
    let seq: i64 = r.get(1)?;
    let parent_b: Option<Vec<u8>> = r.get(2)?;
    let restored_b: Option<Vec<u8>> = r.get(3)?;
    let at: i64 = r.get(4)?;
    let actor: String = r.get(5)?;
    let message: String = r.get(6)?;
    let active_b: Vec<u8> = r.get(7)?;
    let archived_b: Vec<u8> = r.get(8)?;
    let ticket_b: Vec<u8> = r.get(9)?;
    let edge_b: Vec<u8> = r.get(10)?;
    let changes_b: Vec<u8> = r.get(11)?;

    Ok((|| {
        Ok(SnapshotHeader {
            hash: blob_to_hash(&hash_b)?,
            seq,
            parent: parent_b.as_deref().map(blob_to_hash).transpose()?,
            restored_from: restored_b.as_deref().map(blob_to_hash).transpose()?,
            at,
            actor,
            message,
            active_memory_set: blob_to_hash(&active_b)?,
            archived_memory_set: blob_to_hash(&archived_b)?,
            ticket_set: blob_to_hash(&ticket_b)?,
            edge_set: blob_to_hash(&edge_b)?,
            changes_digest: blob_to_hash(&changes_b)?,
        })
    })())
}

/// Reads the current global lease epoch.
pub fn load_current_epoch_tx(conn: &Connection) -> Result<i64, DomainError> {
    conn.query_row(
        "SELECT current_epoch FROM lease_state WHERE singleton = 1",
        [],
        |r| r.get(0),
    )
    .map_err(|_| DomainError::new(ErrorCode::Corrupt, "missing lease_state row"))
}

/// Checks `requests` table for an existing idempotency receipt.
pub fn lookup_request_receipt(
    conn: &Connection,
    request_id: &str,
    expected_digest: &[u8; 32],
) -> Result<Option<String>, DomainError> {
    let existing: Option<(Vec<u8>, String)> = conn
        .query_row(
            "SELECT request_digest, receipt_json FROM requests WHERE request_id = ?1",
            params![request_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed reading requests receipt"))?;
    let Some((stored_digest, receipt_json)) = existing else {
        return Ok(None);
    };
    if stored_digest.as_slice() != expected_digest.as_slice() {
        return Err(DomainError::new(
            ErrorCode::IdempotencyMismatch,
            "requestId was already used with a different mutation payload",
        ));
    }
    Ok(Some(receipt_json))
}

/// Persists a durable mutation receipt inside the same transaction.
#[expect(
    clippy::too_many_arguments,
    reason = "durable receipt row binds all 7 columns of requests table atomically"
)]
pub fn save_request_receipt(
    tx: &Transaction<'_>,
    request_id: &str,
    request_digest: &[u8; 32],
    op: &str,
    result_snapshot: Option<&[u8; 32]>,
    released_event_id: Option<i64>,
    receipt_json: &str,
    created_at: i64,
) -> Result<(), DomainError> {
    tx.execute(
        "INSERT INTO requests (
            request_id, request_digest, op, result_snapshot, released_event_id, receipt_json, created_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            request_id,
            request_digest.as_slice(),
            op,
            result_snapshot.map(|h| h.as_slice()),
            released_event_id,
            receipt_json,
            created_at,
        ],
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed persisting request receipt"))?;
    Ok(())
}

/// Preflights a mutation receipt envelope against the caller's budget before commit.
pub fn preflight_envelope<T: serde::Serialize>(
    data: &T,
    budget: EffectiveBudget,
) -> Result<String, DomainError> {
    let env = EnvelopeOk {
        v: WIRE_VERSION,
        ok: true,
        data,
        truncated: false,
    };
    let (encoded, meas) = encode_envelope_with_lf(&env)
        .map_err(|_| DomainError::new(ErrorCode::InternalError, "receipt encoding failed"))?;
    if !fits(meas, budget) {
        return Err(
            DomainError::new(ErrorCode::BudgetTooSmall, "mutation receipt exceeds budget")
                .with_details(ErrorDetails {
                    needed_tokens: Some(meas.tokens),
                    needed_bytes: Some(meas.bytes),
                    ..ErrorDetails::default()
                }),
        );
    }
    Ok(encoded)
}

/// Verifies a replayed receipt fits the caller's current budget without mutating state.
pub fn verify_receipt_fits(receipt: &str, budget: EffectiveBudget) -> Result<String, DomainError> {
    let tokens = crate::contract::count_tokens(receipt);
    let bytes = receipt.len();
    if tokens > budget.tokens || bytes > budget.bytes {
        return Err(
            DomainError::new(ErrorCode::BudgetTooSmall, "replayed receipt exceeds budget")
                .with_details(ErrorDetails {
                    needed_tokens: Some(tokens),
                    needed_bytes: Some(bytes),
                    ..ErrorDetails::default()
                }),
        );
    }
    Ok(receipt.to_owned())
}

/// Enforces the local ledger storage ceiling with WAL headroom (`ARCHITECTURE.md:174`).
pub fn enforce_storage_cap(conn: &Connection, ledger_db: &Path) -> Result<(), DomainError> {
    let cap: i64 = conn
        .query_row(
            "SELECT storage_cap_bytes FROM project WHERE singleton = 1",
            [],
            |r| r.get(0),
        )
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "missing project storage cap"))?;
    let cap_u64 = u64::try_from(cap).unwrap_or(DEFAULT_LEDGER_STORAGE_CAP_BYTES);
    let wal_path = Path::new(&format!("{}-wal", ledger_db.to_string_lossy())).to_path_buf();
    let used = file_size_or_zero(ledger_db).saturating_add(file_size_or_zero(&wal_path));
    if used.saturating_add(STORAGE_CAP_WAL_RESERVE_BYTES) > cap_u64 {
        return Err(DomainError::new(
            ErrorCode::DiskFull,
            "ledger reached configured storage ceiling; history is never pruned automatically",
        ));
    }
    Ok(())
}

/// Decodes a validated 64-hex string into `[u8; 32]`.
pub fn decode_hex_hash(hex_str: &str) -> Result<[u8; 32], DomainError> {
    let raw = hex::decode(hex_str)
        .map_err(|_| DomainError::new(ErrorCode::InvalidInput, "invalid hex digest"))?;
    blob_to_hash(&raw)
}

fn map_sqlite_write_err(err: rusqlite::Error) -> DomainError {
    if is_sqlite_busy(&err) {
        DomainError::new(ErrorCode::Busy, "ledger writer busy")
    } else if is_sqlite_disk_full(&err) {
        DomainError::new(ErrorCode::DiskFull, "storage exhausted during ledger write")
    } else {
        DomainError::new(ErrorCode::IoError, "ledger write failed")
    }
}

fn sleep_with_deadline(ms: u64, start: Instant) -> Result<(), DomainError> {
    if start.elapsed() + Duration::from_millis(ms) > Duration::from_secs(1) {
        return Err(DomainError::new(
            ErrorCode::DeadlineExceeded,
            "ledger writer retry deadline (1s) exceeded",
        ));
    }
    thread::sleep(Duration::from_millis(ms));
    Ok(())
}
