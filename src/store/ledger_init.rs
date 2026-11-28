//! Crash-atomic ledger genesis creation and trusted worktree root registration (`engram init`).

use std::fs;
use std::path::Path;
use std::time::Duration;

use rusqlite::{Connection, OpenFlags, TransactionBehavior, params};
use uuid::Uuid;

use crate::contract::{DomainError, ErrorCode, detect_secret};
use crate::core::ledger::{SnapshotPreimage, hash_changes, hash_snapshot};
use crate::store::ledger::{LedgerStore, load_head_snapshot_tx};
use crate::store::ledger_sets::seed_empty_sets;
use crate::store::ledger_tx::insert_snapshot_row;
use crate::store::migrations::{
    apply_pending_migrations, configure_ledger_connection, verify_ledger_on_open,
};
use crate::store::{
    DEFAULT_LEDGER_STORAGE_CAP_BYTES, MaintenanceLockGuard, ProjectPaths, RegisteredRootEntry,
    ensure_private_dir, map_sqlite_read_err, open_private_file_create, path_fs_identity,
    publish_file_no_clobber, sync_dir, update_root_registry, verify_db_and_sidecars,
};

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
        conn.busy_timeout(Duration::from_millis(250))
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed setting busy_timeout"))?;
        verify_ledger_on_open(&conn)?;
        configure_ledger_connection(&conn)?;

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
            .map_err(|e| map_sqlite_read_err(&e, "missing project singleton"))?;
        let head_bytes: Vec<u8> = tx
            .query_row(
                "SELECT hash FROM snapshots ORDER BY seq DESC LIMIT 1",
                [],
                |r| r.get(0),
            )
            .map_err(|e| map_sqlite_read_err(&e, "missing head snapshot"))?;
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
        let busy: i64 = conn
            .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |r| r.get(0))
            .map_err(|_| DomainError::new(ErrorCode::IoError, "genesis WAL checkpoint failed"))?;
        if busy != 0 {
            return Err(DomainError::new(
                ErrorCode::Busy,
                "genesis WAL checkpoint did not complete cleanly",
            ));
        }
        verify_ledger_on_open(&conn)?;
        Ok(())
    })();
    if let Err(err) = init_res {
        for suffix in ["-wal", "-shm"] {
            let p = Path::new(&format!("{}{}", staged.to_string_lossy(), suffix)).to_path_buf();
            let _ = fs::remove_file(&p);
        }
        let _ = fs::remove_file(&staged);
        return Err(err);
    }
    let verify_standalone = (|| -> Result<(), DomainError> {
        let ro = Connection::open_with_flags(
            &staged,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed reopening staged genesis DB"))?;
        verify_ledger_on_open(&ro)?;
        let _ = load_head_snapshot_tx(&ro)?;
        Ok(())
    })();
    if let Err(err) = verify_standalone {
        let _ = fs::remove_file(&staged);
        return Err(err);
    }
    let f = fs::File::open(&staged).map_err(|_| {
        let _ = fs::remove_file(&staged);
        DomainError::new(
            ErrorCode::IoError,
            "failed opening staged genesis DB for sync",
        )
    })?;
    if f.sync_all().is_err() {
        let _ = fs::remove_file(&staged);
        return Err(DomainError::new(
            ErrorCode::IoError,
            "failed fsyncing staged genesis DB",
        ));
    }
    drop(f);
    match publish_file_no_clobber(&staged, ledger_db) {
        Ok(()) => {
            sync_dir(project_dir)?;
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
