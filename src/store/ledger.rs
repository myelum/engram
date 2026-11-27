//! Authoritative ledger store (`engram.db`): init, open, write-tx retry, commit, rollback, backup.

use std::path::Path;
use std::thread;
use std::time::{Duration, Instant};

use rusqlite::{
    Connection, OpenFlags, OptionalExtension, Transaction, TransactionBehavior, params,
};
use uuid::Uuid;

use crate::contract::{
    CommitArgs, CommitData, DomainError, EffectiveBudget, EnvelopeOk, ErrorCode, ErrorDetails,
    ReleaseClaimSpec, RollbackArgs, RollbackData, WIRE_VERSION, encode_envelope_with_lf, fits,
};
use crate::core::activity::validate_fenced_release;
use crate::core::ledger::{
    SnapshotPreimage, hash_changes, hash_commit_request, hash_rollback_request, hash_snapshot,
};
use crate::store::activity_store::{delete_claim_head_tx, load_claim_head_tx};
use crate::store::cache::is_sqlite_busy;
use crate::store::ledger_commit::{apply_commit_changes, revoke_ineligible_claims_tx};
use crate::store::ledger_sets::{blob_to_hash, seed_empty_sets};
use crate::store::migrations::{
    apply_pending_migrations, configure_ledger_connection, online_backup_ledger,
    verify_ledger_on_open,
};
use crate::store::{
    DEFAULT_LEDGER_STORAGE_CAP_BYTES, MaintenanceLockGuard, ProjectPaths, RegisteredRootEntry,
    STORAGE_CAP_WAL_RESERVE_BYTES, ensure_private_dir, file_size_or_zero, load_root_registry,
    path_fs_identity, save_root_registry, set_private_file_mode, verify_private_path,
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
    /// Operator `init --root DIR`: creates `engram.db` if absent and registers the trusted root.
    pub fn init_or_register_root(
        paths: &ProjectPaths,
        now_secs: i64,
    ) -> Result<(String, String, bool), DomainError> {
        ensure_private_dir(&paths.data_dir)?;
        ensure_private_dir(&paths.data_dir.join("projects"))?;
        ensure_private_dir(&paths.project_dir)?;
        let _lock = MaintenanceLockGuard::acquire_shared(&paths.maintenance_lock)?;

        let created = !paths.ledger_db.exists();
        let mut conn = Connection::open_with_flags(
            &paths.ledger_db,
            OpenFlags::SQLITE_OPEN_READ_WRITE
                | OpenFlags::SQLITE_OPEN_CREATE
                | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed opening engram.db for init"))?;
        if created {
            set_private_file_mode(&paths.ledger_db)?;
        } else {
            verify_private_path(&paths.ledger_db, false)?;
        }
        configure_ledger_connection(&conn)?;

        if created {
            apply_pending_migrations(&mut conn, now_secs)?;
            let project_id = Uuid::new_v4().hyphenated().to_string();
            seed_genesis_project(&mut conn, &project_id, now_secs)?;
        }
        verify_ledger_on_open(&conn)?;

        let fs_id = path_fs_identity(&paths.root_path)?;
        let root_str = paths.root_path.to_string_lossy().into_owned();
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

        let mut reg = load_root_registry(&paths.data_dir)?;
        reg.roots.insert(
            root_str,
            RegisteredRootEntry {
                project_key: paths.project_key.clone(),
                root_id: paths.root_id.clone(),
                fs_identity: fs_id,
            },
        );
        save_root_registry(&paths.data_dir, &reg)?;

        Ok((project_id, hex::encode(head_bytes), created))
    }

    /// Opens an existing `engram.db`, checking permissions, maintenance lock, schema version,
    /// `PRAGMA quick_check`, root registration, and project identity (`ARCHITECTURE.md:171`).
    pub fn open(paths: ProjectPaths) -> Result<Self, DomainError> {
        verify_private_path(&paths.project_dir, true)?;
        verify_private_path(&paths.ledger_db, false)?;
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

    /// Executes an idempotent write transaction with up to 3 bounded retries within 1 s.
    pub(crate) fn run_write_tx<T, F>(&mut self, mut body: F) -> Result<T, DomainError>
    where
        F: FnMut(&Transaction<'_>) -> Result<T, DomainError>,
    {
        let start = Instant::now();
        let backoffs_ms = [15u64, 45, 120];
        let mut attempt = 0usize;
        loop {
            match self
                .conn
                .transaction_with_behavior(TransactionBehavior::Immediate)
            {
                Ok(tx) => match body(&tx) {
                    Ok(val) => match tx.commit() {
                        Ok(()) => return Ok(val),
                        Err(e) if is_sqlite_busy(&e) && attempt < backoffs_ms.len() => {
                            sleep_with_deadline(backoffs_ms[attempt], start)?;
                            attempt += 1;
                        }
                        Err(e) if is_sqlite_busy(&e) => {
                            return Err(DomainError::new(ErrorCode::Busy, "ledger writer busy"));
                        }
                        Err(_) => {
                            return Err(DomainError::new(
                                ErrorCode::IoError,
                                "ledger commit failed",
                            ));
                        }
                    },
                    Err(err) if err.code == ErrorCode::Busy && attempt < backoffs_ms.len() => {
                        drop(tx);
                        sleep_with_deadline(backoffs_ms[attempt], start)?;
                        attempt += 1;
                    }
                    Err(err) => return Err(err),
                },
                Err(e) if is_sqlite_busy(&e) && attempt < backoffs_ms.len() => {
                    sleep_with_deadline(backoffs_ms[attempt], start)?;
                    attempt += 1;
                }
                Err(e) if is_sqlite_busy(&e) => {
                    return Err(DomainError::new(ErrorCode::Busy, "ledger writer busy"));
                }
                Err(_) => {
                    return Err(DomainError::new(
                        ErrorCode::IoError,
                        "failed starting write transaction",
                    ));
                }
            }
        }
    }

    /// Atomic `commit` with replay, CAS `expectHead`, optional fenced `releaseClaim`,
    /// 32-bucket CoW sets, DAG + pin validation, and receipt preflight (`ARCHITECTURE.md:55`).
    pub fn commit(
        &mut self,
        args: &CommitArgs,
        now_secs: i64,
        budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        let actor = args.actor.as_deref().unwrap_or("agent").to_owned();
        let req_digest = hash_commit_request(args, &actor);
        let project_id = self.project_id.clone();
        let ledger_path = self.paths.ledger_db.clone();
        self.run_write_tx(|tx| {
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
        now_secs: i64,
        budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        let actor = args.actor.as_deref().unwrap_or("agent").to_owned();
        let req_digest = hash_rollback_request(args, &actor);
        let project_id = self.project_id.clone();
        let ledger_path = self.paths.ledger_db.clone();
        let target_hash = decode_hex_hash(&args.target)?;
        self.run_write_tx(|tx| {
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

fn check_expected_head_tx(
    tx: &Transaction<'_>,
    expect_head: &str,
    conflict_msg: &str,
) -> Result<(SnapshotHeader, String), DomainError> {
    let head = load_head_snapshot_tx(tx)?;
    let head_hex = hex::encode(head.hash);
    if head_hex != expect_head {
        return Err(
            DomainError::new(ErrorCode::Conflict, conflict_msg).with_details(ErrorDetails {
                current_head: Some(head_hex),
                ..ErrorDetails::default()
            }),
        );
    }
    Ok((head, head_hex))
}

#[expect(
    clippy::too_many_arguments,
    reason = "single atomic commit transaction helper taking transaction inputs"
)]
fn execute_commit_tx(
    tx: &Transaction<'_>,
    args: &CommitArgs,
    actor: &str,
    req_digest: &[u8; 32],
    project_id: &str,
    ledger_path: &Path,
    now_secs: i64,
    budget: EffectiveBudget,
) -> Result<String, DomainError> {
    if let Some(replayed) = lookup_request_receipt(tx, &args.request_id, req_digest)? {
        return verify_receipt_fits(&replayed, budget);
    }
    enforce_storage_cap(tx, ledger_path)?;

    let (head, head_hex) =
        check_expected_head_tx(tx, &args.expect_head, "Read HEAD and reapply the change.")?;
    let epoch = load_current_epoch_tx(tx)?;
    if let Some(rc) = &args.release_claim {
        let claim_id: i64 = rc.claim_id.parse().unwrap_or(0);
        let live = load_claim_head_tx(tx, epoch, &rc.story)?;
        validate_fenced_release(live.as_ref(), claim_id, &rc.run, now_secs)?;
    }

    let applied = apply_commit_changes(tx, &head, &args.changes, now_secs)?;
    let changes_digest = hash_changes(&args.changes);
    let next_seq = head.seq.saturating_add(1);
    let snap_hash = hash_snapshot(&SnapshotPreimage {
        project_id: project_id.to_owned(),
        seq: next_seq,
        parent: Some(head.hash),
        restored_from: None,
        active_memory_set: applied.active_root,
        archived_memory_set: applied.archived_root,
        ticket_set: applied.ticket_root,
        edge_set: applied.edge_root,
        changes_digest,
        message: args.message.clone(),
        actor: actor.to_owned(),
        at: now_secs,
    });
    insert_snapshot_row(
        tx,
        &snap_hash,
        next_seq,
        Some(&head.hash),
        None,
        now_secs,
        actor,
        &args.message,
        (
            &applied.active_root,
            &applied.archived_root,
            &applied.ticket_root,
            &applied.edge_root,
        ),
        &changes_digest,
    )?;
    tx.execute(
        "INSERT INTO activity_events (kind, at, snapshot, epoch) VALUES ('snapshot', ?1, ?2, ?3)",
        params![now_secs, snap_hash.as_slice(), epoch],
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed appending snapshot event"))?;

    let released_event_id = match &args.release_claim {
        Some(rc) => release_claim_in_commit_tx(tx, rc, epoch, &snap_hash, now_secs)?,
        None => None,
    };
    revoke_ineligible_claims_tx(
        tx,
        epoch,
        &snap_hash,
        now_secs,
        &applied.tickets,
        &applied.blocked_stories,
    )?;

    let receipt_data = CommitData {
        snapshot: hex::encode(snap_hash),
        parent: head_hex,
        released_event_id: released_event_id.map(|id| id.to_string()),
    };
    let encoded = preflight_envelope(&receipt_data, budget)?;
    save_request_receipt(
        tx,
        &args.request_id,
        req_digest,
        "commit",
        Some(&snap_hash),
        released_event_id,
        &encoded,
        now_secs,
    )?;
    Ok(encoded)
}

#[expect(
    clippy::too_many_arguments,
    reason = "single atomic rollback transaction helper taking transaction inputs"
)]
fn execute_rollback_tx(
    tx: &Transaction<'_>,
    args: &RollbackArgs,
    actor: &str,
    req_digest: &[u8; 32],
    project_id: &str,
    ledger_path: &Path,
    target_hash: &[u8; 32],
    now_secs: i64,
    budget: EffectiveBudget,
) -> Result<String, DomainError> {
    if let Some(replayed) = lookup_request_receipt(tx, &args.request_id, req_digest)? {
        return verify_receipt_fits(&replayed, budget);
    }
    enforce_storage_cap(tx, ledger_path)?;

    let (head, head_hex) =
        check_expected_head_tx(tx, &args.expect_head, "Read HEAD and reapply rollback.")?;
    let target = load_snapshot_by_hash_tx(tx, target_hash)?.ok_or_else(|| {
        DomainError::new(ErrorCode::NotFound, "rollback target snapshot not found")
    })?;

    let changes_digest = hash_changes(&[]);
    let next_seq = head.seq.saturating_add(1);
    let message = format!("rollback to {}", &args.target[..12]);
    let snap_hash = hash_snapshot(&SnapshotPreimage {
        project_id: project_id.to_owned(),
        seq: next_seq,
        parent: Some(head.hash),
        restored_from: Some(target.hash),
        active_memory_set: target.active_memory_set,
        archived_memory_set: target.archived_memory_set,
        ticket_set: target.ticket_set,
        edge_set: target.edge_set,
        changes_digest,
        message: message.clone(),
        actor: actor.to_owned(),
        at: now_secs,
    });
    insert_snapshot_row(
        tx,
        &snap_hash,
        next_seq,
        Some(&head.hash),
        Some(&target.hash),
        now_secs,
        actor,
        &message,
        (
            &target.active_memory_set,
            &target.archived_memory_set,
            &target.ticket_set,
            &target.edge_set,
        ),
        &changes_digest,
    )?;

    let new_epoch = load_current_epoch_tx(tx)?.saturating_add(1);
    tx.execute(
        "UPDATE lease_state SET current_epoch = ?1 WHERE singleton = 1",
        params![new_epoch],
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed bumping lease epoch"))?;
    tx.execute("DELETE FROM claim_heads", [])
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed clearing claim_heads"))?;
    tx.execute(
        "INSERT INTO activity_events (kind, at, snapshot, epoch) VALUES ('rollback', ?1, ?2, ?3)",
        params![now_secs, snap_hash.as_slice(), new_epoch],
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed recording rollback event"))?;

    let data = RollbackData {
        snapshot: hex::encode(snap_hash),
        parent: head_hex,
        restored_from: args.target.clone(),
    };
    let encoded = preflight_envelope(&data, budget)?;
    save_request_receipt(
        tx,
        &args.request_id,
        req_digest,
        "rollback",
        Some(&snap_hash),
        None,
        &encoded,
        now_secs,
    )?;
    Ok(encoded)
}

fn release_claim_in_commit_tx(
    tx: &Transaction<'_>,
    rc: &ReleaseClaimSpec,
    epoch: i64,
    snap_hash: &[u8; 32],
    now_secs: i64,
) -> Result<Option<i64>, DomainError> {
    let claim_id: i64 = rc.claim_id.parse().unwrap_or(0);
    let Some(row) = load_claim_head_tx(tx, epoch, &rc.story)? else {
        return Ok(None);
    };
    tx.execute(
        "INSERT INTO activity_events (
            kind, at, snapshot, story, epoch, claim_id, run, turn, session, harness, model, worktree
         ) VALUES ('released', ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        params![
            now_secs,
            snap_hash.as_slice(),
            rc.story,
            epoch,
            claim_id,
            row.run,
            row.turn,
            row.session,
            row.harness,
            row.model,
            row.worktree,
        ],
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed appending released event"))?;
    let event_id = tx.last_insert_rowid();
    delete_claim_head_tx(tx, epoch, &rc.story)?;
    Ok(Some(event_id))
}

#[expect(
    clippy::too_many_arguments,
    reason = "single INSERT statement binding all columns of snapshots table"
)]
fn insert_snapshot_row(
    tx: &Transaction<'_>,
    snap_hash: &[u8; 32],
    seq: i64,
    parent: Option<&[u8; 32]>,
    restored_from: Option<&[u8; 32]>,
    at: i64,
    actor: &str,
    message: &str,
    sets: (&[u8; 32], &[u8; 32], &[u8; 32], &[u8; 32]),
    changes_digest: &[u8; 32],
) -> Result<(), DomainError> {
    tx.execute(
        "INSERT INTO snapshots (
            hash, seq, parent, restored_from, at, actor, message,
            active_memory_set, archived_memory_set, ticket_set, edge_set, changes_digest
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        params![
            snap_hash.as_slice(),
            seq,
            parent.map(|h| h.as_slice()),
            restored_from.map(|h| h.as_slice()),
            at,
            actor,
            message,
            sets.0.as_slice(),
            sets.1.as_slice(),
            sets.2.as_slice(),
            sets.3.as_slice(),
            changes_digest.as_slice(),
        ],
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed inserting snapshot"))?;
    Ok(())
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
