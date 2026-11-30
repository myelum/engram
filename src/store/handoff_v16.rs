//! AW8a: handoff resolve and auto-checkpoint rules.

use std::path::Path;

use rusqlite::{Connection, OptionalExtension, params};

use crate::contract::{
    DomainError, EffectiveBudget, ErrorCode, HandoffResolveArgs, HandoffResolveData,
};
use crate::store::ledger::{LedgerStore, enforce_storage_cap, preflight_envelope};
use crate::store::{map_sqlite_read_err, map_sqlite_stmt_err};

/// Closes one handoff by id, returning whether it was already resolved (`true` = no write).
/// Unknown ids yield `not_found`; an existing `resolved_at` timestamp is never rewritten.
/// Open handoffs enforce the storage ceiling before the write (`ARCHITECTURE.md:174`).
pub fn resolve_handoff_tx(
    conn: &Connection,
    handoff_id: i64,
    now_secs: i64,
    ledger_db: &Path,
) -> Result<bool, DomainError> {
    let resolved_at: Option<i64> = conn
        .query_row(
            "SELECT resolved_at FROM handoffs WHERE handoff_id = ?1",
            params![handoff_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| map_sqlite_read_err(&e, "failed reading handoff row"))?
        .ok_or_else(|| DomainError::new(ErrorCode::NotFound, "handoff record not found"))?;
    if resolved_at.is_some() {
        return Ok(true);
    }
    enforce_storage_cap(conn, ledger_db)?;
    conn.execute(
        "UPDATE handoffs SET resolved_at = ?1 WHERE handoff_id = ?2 AND resolved_at IS NULL",
        params![now_secs, handoff_id],
    )
    .map_err(|e| map_sqlite_stmt_err(&e, "failed resolving handoff"))?;
    Ok(false)
}

impl LedgerStore {
    /// Closes one handoff by id; idempotent by value, with no request-receipt replay.
    pub fn handoff_resolve(
        &mut self,
        args: &HandoffResolveArgs,
        clock_fn: &dyn Fn() -> i64,
        budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        // Wire validation guarantees `^[0-9]{1,20}$`; ids beyond i64 cannot exist in the ledger.
        let handoff_id = args
            .id
            .parse::<i64>()
            .map_err(|_| DomainError::new(ErrorCode::NotFound, "handoff record not found"))?;
        let ledger_path = self.paths.ledger_db.clone();
        self.run_write_tx(clock_fn, |tx, now_secs| {
            let already_resolved = resolve_handoff_tx(tx, handoff_id, now_secs, &ledger_path)?;
            let data = HandoffResolveData {
                id: args.id.clone(),
                already_resolved,
            };
            preflight_envelope(&data, budget)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Missing ledger file: `file_size_or_zero` reports 0, so only the cap and WAL reserve decide.
    const NO_DB: &str = "/nonexistent-engram-handoff-v16-test.db";
    const ROOMY_CAP: i64 = 512 * 1024 * 1024;

    /// Minimal in-memory fixture: handoff 1 open, handoff 2 resolved at t=100.
    fn fixture(cap_bytes: i64) -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE handoffs (handoff_id INTEGER PRIMARY KEY, resolved_at INTEGER);
             CREATE TABLE project (singleton INTEGER PRIMARY KEY, storage_cap_bytes INTEGER);
             INSERT INTO handoffs (handoff_id, resolved_at) VALUES (1, NULL), (2, 100);",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO project (singleton, storage_cap_bytes) VALUES (1, ?1)",
            params![cap_bytes],
        )
        .unwrap();
        conn
    }

    fn resolved_at(conn: &Connection, id: i64) -> Option<i64> {
        conn.query_row(
            "SELECT resolved_at FROM handoffs WHERE handoff_id = ?1",
            params![id],
            |r| r.get(0),
        )
        .unwrap()
    }

    #[test]
    fn resolve_open_handoff_stamps_once_and_keeps_timestamp() {
        let conn = fixture(ROOMY_CAP);
        assert!(!resolve_handoff_tx(&conn, 1, 500, Path::new(NO_DB)).unwrap());
        assert_eq!(resolved_at(&conn, 1), Some(500));
        assert!(resolve_handoff_tx(&conn, 1, 900, Path::new(NO_DB)).unwrap());
        assert_eq!(
            resolved_at(&conn, 1),
            Some(500),
            "already-resolved handoff must keep its original timestamp"
        );
    }

    #[test]
    fn resolve_already_resolved_reports_true_without_write() {
        let conn = fixture(ROOMY_CAP);
        assert!(resolve_handoff_tx(&conn, 2, 500, Path::new(NO_DB)).unwrap());
        assert_eq!(resolved_at(&conn, 2), Some(100));
    }

    #[test]
    fn resolve_unknown_id_is_not_found() {
        let conn = fixture(ROOMY_CAP);
        let err = resolve_handoff_tx(&conn, 99, 500, Path::new(NO_DB)).unwrap_err();
        assert_eq!(err.code, ErrorCode::NotFound);
    }

    #[test]
    fn resolve_at_ceiling_blocks_open_but_not_resolved() {
        let conn = fixture(1);
        let err = resolve_handoff_tx(&conn, 1, 500, Path::new(NO_DB)).unwrap_err();
        assert_eq!(err.code, ErrorCode::DiskFull);
        assert_eq!(resolved_at(&conn, 1), None, "blocked write must not stamp");
        assert!(
            resolve_handoff_tx(&conn, 2, 500, Path::new(NO_DB)).unwrap(),
            "already-resolved no-op must skip the cap check"
        );
    }
}
