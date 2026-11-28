//! SQLite write transactions for fenced live leases (`claim`, `heartbeat`, `release`,
//! and operator `revoke`).

use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{Connection, OptionalExtension, Transaction, params};

use crate::contract::{
    CanonicalValue, ClaimArgs, ClaimData, DomainError, EffectiveBudget, ErrorCode, HeartbeatArgs,
    HeartbeatData, LeaseMode, ReleaseArgs, ReleaseData, StoryStatus, TicketKind, canonical_obj,
    format_utc_timestamp, parse_positive_decimal_id,
};
use crate::core::activity::{
    ClaimDecision, HeartbeatDecision, LiveClaimRow, evaluate_claim_acquisition, evaluate_heartbeat,
    validate_fenced_release,
};
use crate::core::ledger::hash_domain;
use crate::store::ledger::{
    LedgerStore, enforce_storage_cap, load_current_epoch_tx, load_head_snapshot_tx,
    lookup_request_receipt, preflight_envelope, save_request_receipt, verify_receipt_fits,
};
use crate::store::ledger_sets::{IdSetKind, load_id_set_map, load_ticket_rev};

/// Reads the live `claim_heads` row for `(epoch, story)` inside a transaction.
pub fn load_claim_head_tx(
    conn: &Connection,
    epoch: i64,
    story: &str,
) -> Result<Option<LiveClaimRow>, DomainError> {
    conn.query_row(
        "SELECT epoch, story, claim_id, run, turn, session, harness, model, worktree,
                lease_mode, last_heartbeat_at, expires_at, beat_seq, last_beat_model
         FROM claim_heads WHERE epoch = ?1 AND story = ?2",
        params![epoch, story],
        decode_claim_row,
    )
    .optional()
    .map_err(|e| crate::store::map_sqlite_read_err(&e, "failed reading claim_heads"))?
    .transpose()
}

/// Deletes one `(epoch, story)` row from `claim_heads`.
pub fn delete_claim_head_tx(
    tx: &Transaction<'_>,
    epoch: i64,
    story: &str,
) -> Result<(), DomainError> {
    tx.execute(
        "DELETE FROM claim_heads WHERE epoch = ?1 AND story = ?2",
        params![epoch, story],
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed deleting claim_heads row"))?;
    Ok(())
}

impl LedgerStore {
    /// Acquires an exclusive fenced lease on an eligible story at HEAD (`ARCHITECTURE.md:113-117`).
    pub fn claim(
        &mut self,
        args: &ClaimArgs,
        clock_fn: &dyn Fn() -> i64,
        budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        let worktree = self.paths.root_id.clone();
        let ledger_path = self.paths.ledger_db.clone();
        let req_digest = hash_domain(
            "engram.v1.request.claim",
            &canonical_obj([
                ("harness", CanonicalValue::String(args.harness.clone())),
                (
                    "leaseMode",
                    CanonicalValue::String(args.lease_mode.as_str().to_owned()),
                ),
                ("model", CanonicalValue::String(args.model.clone())),
                ("run", CanonicalValue::String(args.run.clone())),
                ("session", CanonicalValue::String(args.session.clone())),
                ("story", CanonicalValue::String(args.story.clone())),
                ("turn", CanonicalValue::String(args.turn.clone())),
                ("worktree", CanonicalValue::String(worktree.clone())),
            ]),
        );

        self.run_write_tx(clock_fn, |tx, now_secs| {
            if let Some(replayed) = lookup_request_receipt(tx, &args.request_id, &req_digest)? {
                return verify_receipt_fits(&replayed, budget);
            }
            enforce_storage_cap(tx, &ledger_path)?;
            let head = load_head_snapshot_tx(tx)?;
            verify_story_claimable_at_head(tx, &head, &args.story)?;

            let epoch = load_current_epoch_tx(tx)?;
            let existing = load_claim_head_tx(tx, epoch, &args.story)?;
            let decision = evaluate_claim_acquisition(existing.as_ref(), now_secs)?;
            if let ClaimDecision::ExpireAndGrant { expired_claim_id } = decision
                && let Some(old) = &existing
            {
                log_expired_event_tx(tx, now_secs, &head.hash, epoch, expired_claim_id, old)?;
            }

            let expires_at = now_secs + args.lease_mode.ttl_seconds();
            let claim_id = insert_claimed_and_head_tx(
                tx,
                args,
                &head.hash,
                epoch,
                &worktree,
                now_secs,
                expires_at,
                &req_digest,
            )?;

            let data = ClaimData {
                story: args.story.clone(),
                claim_id: claim_id.to_string(),
                lease_mode: args.lease_mode,
                expires_at: format_utc_timestamp(expires_at),
            };
            let encoded = preflight_envelope(&data, budget)?;
            save_request_receipt(
                tx,
                &args.request_id,
                &req_digest,
                "claim",
                Some(&head.hash),
                Some(claim_id),
                &encoded,
                now_secs,
            )?;
            Ok(encoded)
        })
    }

    /// Renews a live fenced lease in place (`claim_heads`); appends an event ONLY on `model_changed`.
    pub fn heartbeat(
        &mut self,
        args: &HeartbeatArgs,
        clock_fn: &dyn Fn() -> i64,
        budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        let claim_id = parse_positive_decimal_id(&args.claim_id, "claimId")?;
        let ledger_path = self.paths.ledger_db.clone();

        self.run_write_tx(clock_fn, |tx, now_secs| {
            let epoch = load_current_epoch_tx(tx)?;
            let existing = load_claim_head_tx(tx, epoch, &args.story)?;
            let decision = evaluate_heartbeat(
                existing.as_ref(),
                claim_id,
                &args.run,
                args.beat_seq,
                args.model.as_deref(),
                now_secs,
            )?;
            if !matches!(decision, HeartbeatDecision::ReplayWithoutExtend { .. }) {
                enforce_storage_cap(tx, &ledger_path)?;
            }
            let final_expires = apply_heartbeat_decision_tx(
                tx,
                epoch,
                existing.as_ref(),
                args.beat_seq,
                now_secs,
                decision,
            )?;
            let data = HeartbeatData {
                claim_id: args.claim_id.clone(),
                beat_seq: args.beat_seq,
                expires_at: format_utc_timestamp(final_expires),
            };
            preflight_envelope(&data, budget)
        })
    }

    /// Explicitly releases an unexpired fenced lease with a durable receipt.
    pub fn release(
        &mut self,
        args: &ReleaseArgs,
        clock_fn: &dyn Fn() -> i64,
        budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        let claim_id = parse_positive_decimal_id(&args.claim_id, "claimId")?;
        let ledger_path = self.paths.ledger_db.clone();
        let req_digest = hash_domain(
            "engram.v1.request.release",
            &canonical_obj([
                ("claimId", CanonicalValue::String(args.claim_id.clone())),
                ("run", CanonicalValue::String(args.run.clone())),
                ("story", CanonicalValue::String(args.story.clone())),
            ]),
        );

        self.run_write_tx(clock_fn, |tx, now_secs| {
            if let Some(replayed) = lookup_request_receipt(tx, &args.request_id, &req_digest)? {
                return verify_receipt_fits(&replayed, budget);
            }
            enforce_storage_cap(tx, &ledger_path)?;

            let epoch = load_current_epoch_tx(tx)?;
            let existing = load_claim_head_tx(tx, epoch, &args.story)?;
            validate_fenced_release(existing.as_ref(), claim_id, &args.run, now_secs)?;
            let head = load_head_snapshot_tx(tx)?;
            let Some(row) = existing else {
                return Err(DomainError::new(ErrorCode::LeaseLost, "claim missing"));
            };

            tx.execute(
                "INSERT INTO activity_events (
                    kind, at, snapshot, story, epoch, claim_id, run, turn, session, harness, model, worktree, request_id, request_digest, last_heartbeat_at, beat_count
                 ) VALUES ('released', ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
                params![
                    now_secs,
                    head.hash.as_slice(),
                    args.story,
                    epoch,
                    claim_id,
                    row.run,
                    row.turn,
                    row.session,
                    row.harness,
                    row.model,
                    row.worktree,
                    args.request_id,
                    req_digest.as_slice(),
                    row.last_heartbeat_at,
                    i64::try_from(row.beat_seq).unwrap_or(i64::MAX),
                ],
            )
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed logging released event"))?;
            let event_id = tx.last_insert_rowid();
            delete_claim_head_tx(tx, epoch, &args.story)?;

            let data = ReleaseData {
                event_id: event_id.to_string(),
                state: "released".to_owned(),
                expires_at: None,
            };
            let encoded = preflight_envelope(&data, budget)?;
            save_request_receipt(
                tx,
                &args.request_id,
                &req_digest,
                "release",
                Some(&head.hash),
                Some(event_id),
                &encoded,
                now_secs,
            )?;
            Ok(encoded)
        })
    }

    /// Operator-only `revoke`: requires exact current fence (`expect_claim`), cannot evict a successor.
    pub fn operator_revoke(
        &mut self,
        story: &str,
        expect_claim_id: i64,
        clock_fn: &dyn Fn() -> i64,
    ) -> Result<i64, DomainError> {
        self.run_write_tx(clock_fn, |tx, now_secs| {
            let epoch = load_current_epoch_tx(tx)?;
            let existing = load_claim_head_tx(tx, epoch, story)?;
            let Some(row) = existing else {
                return Err(DomainError::new(
                    ErrorCode::NotFound,
                    "no active claim exists for story in current epoch",
                ));
            };
            if row.claim_id != expect_claim_id {
                return Err(DomainError::new(
                    ErrorCode::Conflict,
                    "expect-claim fence does not match current holder; refusing to evict successor",
                ));
            }
            let head = load_head_snapshot_tx(tx)?;
            tx.execute(
                "INSERT INTO activity_events (
                    kind, at, snapshot, story, epoch, claim_id, run, turn, session, harness, model, worktree, last_heartbeat_at, beat_count
                 ) VALUES ('revoked', ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                params![
                    now_secs,
                    head.hash.as_slice(),
                    story,
                    epoch,
                    row.claim_id,
                    row.run,
                    row.turn,
                    row.session,
                    row.harness,
                    row.model,
                    row.worktree,
                    row.last_heartbeat_at,
                    i64::try_from(row.beat_seq).unwrap_or(i64::MAX),
                ],
            )
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed logging revoked event"))?;
            let event_id = tx.last_insert_rowid();
            delete_claim_head_tx(tx, epoch, story)?;
            Ok(event_id)
        })
    }
}

fn log_expired_event_tx(
    tx: &Transaction<'_>,
    now_secs: i64,
    head_hash: &[u8; 32],
    epoch: i64,
    expired_claim_id: i64,
    old: &LiveClaimRow,
) -> Result<(), DomainError> {
    tx.execute(
        "INSERT INTO activity_events (
            kind, at, snapshot, story, epoch, claim_id, run, turn, session, harness, model, worktree, expires_at, last_heartbeat_at, beat_count
         ) VALUES ('expired', ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
        params![
            now_secs,
            head_hash.as_slice(),
            old.story,
            epoch,
            expired_claim_id,
            old.run,
            old.turn,
            old.session,
            old.harness,
            old.model,
            old.worktree,
            old.expires_at,
            old.last_heartbeat_at,
            i64::try_from(old.beat_seq).unwrap_or(i64::MAX),
        ],
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed logging expired event"))?;
    Ok(())
}

#[expect(
    clippy::too_many_arguments,
    reason = "atomically inserts claimed event and upserts claim_heads row"
)]
fn insert_claimed_and_head_tx(
    tx: &Transaction<'_>,
    args: &ClaimArgs,
    head_hash: &[u8; 32],
    epoch: i64,
    worktree: &str,
    now_secs: i64,
    expires_at: i64,
    req_digest: &[u8; 32],
) -> Result<i64, DomainError> {
    tx.execute(
        "INSERT INTO activity_events (
            kind, at, snapshot, story, epoch, run, turn, session, harness, model, worktree, expires_at, request_id, request_digest
         ) VALUES ('claimed', ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
        params![
            now_secs,
            head_hash.as_slice(),
            args.story,
            epoch,
            args.run,
            args.turn,
            args.session,
            args.harness,
            args.model,
            worktree,
            expires_at,
            args.request_id,
            req_digest.as_slice(),
        ],
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed logging claimed event"))?;
    let claim_id = tx.last_insert_rowid();
    tx.execute(
        "UPDATE activity_events SET claim_id = ?1 WHERE event_id = ?1",
        params![claim_id],
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed recording claim fence"))?;
    tx.execute(
        "INSERT INTO claim_heads (
            epoch, story, claim_id, run, turn, session, harness, model, worktree,
            lease_mode, last_heartbeat_at, expires_at, beat_seq, last_beat_model
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 0, NULL)
         ON CONFLICT(epoch, story) DO UPDATE SET
            claim_id = excluded.claim_id,
            run = excluded.run,
            turn = excluded.turn,
            session = excluded.session,
            harness = excluded.harness,
            model = excluded.model,
            worktree = excluded.worktree,
            lease_mode = excluded.lease_mode,
            last_heartbeat_at = excluded.last_heartbeat_at,
            expires_at = excluded.expires_at,
            beat_seq = 0,
            last_beat_model = NULL",
        params![
            epoch,
            args.story,
            claim_id,
            args.run,
            args.turn,
            args.session,
            args.harness,
            args.model,
            worktree,
            args.lease_mode.as_str(),
            now_secs,
            expires_at,
        ],
    )
    .map_err(|_| DomainError::new(ErrorCode::IoError, "failed upserting claim_heads"))?;
    Ok(claim_id)
}

fn apply_heartbeat_decision_tx(
    tx: &Transaction<'_>,
    epoch: i64,
    existing: Option<&LiveClaimRow>,
    beat_seq: u64,
    now_secs: i64,
    decision: HeartbeatDecision,
) -> Result<i64, DomainError> {
    match decision {
        HeartbeatDecision::ReplayWithoutExtend { expires_at } => Ok(expires_at),
        HeartbeatDecision::Advance {
            new_expires_at,
            new_model,
            model_changed,
        } => {
            let Some(row) = existing else {
                return Err(DomainError::new(ErrorCode::LeaseLost, "claim missing"));
            };
            tx.execute(
                "UPDATE claim_heads
                 SET last_heartbeat_at = ?1, expires_at = ?2, model = ?3, beat_seq = ?4, last_beat_model = ?5
                 WHERE epoch = ?6 AND story = ?7",
                params![
                    now_secs,
                    new_expires_at,
                    new_model,
                    i64::try_from(beat_seq).unwrap_or(i64::MAX),
                    new_model,
                    epoch,
                    row.story,
                ],
            )
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed updating claim_heads"))?;
            if model_changed {
                let head = load_head_snapshot_tx(tx)?;
                tx.execute(
                    "INSERT INTO activity_events (
                        kind, at, snapshot, story, epoch, claim_id, run, turn, session, harness, model, worktree, expires_at
                     ) VALUES ('model_changed', ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                    params![
                        now_secs,
                        head.hash.as_slice(),
                        row.story,
                        epoch,
                        row.claim_id,
                        row.run,
                        row.turn,
                        row.session,
                        row.harness,
                        new_model,
                        row.worktree,
                        new_expires_at,
                    ],
                )
                .map_err(|_| DomainError::new(ErrorCode::IoError, "failed logging model_changed"))?;
            }
            Ok(new_expires_at)
        }
    }
}

fn verify_story_claimable_at_head(
    conn: &Connection,
    head: &crate::store::ledger::SnapshotHeader,
    story_id: &str,
) -> Result<(), DomainError> {
    let (ticket_map, _) = load_id_set_map(conn, IdSetKind::Ticket, &head.ticket_set)?;
    let rev = ticket_map
        .get(story_id)
        .ok_or_else(|| DomainError::new(ErrorCode::NotFound, "story does not exist at HEAD"))?;
    let t = load_ticket_rev(conn, rev)?.record;
    if t.kind != TicketKind::Story {
        return Err(DomainError::new(
            ErrorCode::InvalidTransition,
            "target ticket is an epic, not a claimable story",
        ));
    }
    if t.status == Some(StoryStatus::Done) {
        return Err(DomainError::new(
            ErrorCode::InvalidTransition,
            "done story cannot be claimed",
        ));
    }
    let blocked: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM blocked_stories WHERE ticket_set = ?1 AND edge_set = ?2 AND story = ?3",
            params![
                head.ticket_set.as_slice(),
                head.edge_set.as_slice(),
                story_id
            ],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| crate::store::map_sqlite_read_err(&e, "failed checking blocked status"))?;
    if blocked.is_some() {
        return Err(DomainError::new(
            ErrorCode::InvalidTransition,
            "story is blocked by unsatisfied prerequisites",
        ));
    }
    Ok(())
}

/// Decodes one row from `claim_heads` into a `LiveClaimRow`.
pub(crate) fn decode_claim_row(
    r: &rusqlite::Row<'_>,
) -> rusqlite::Result<Result<LiveClaimRow, DomainError>> {
    let epoch: i64 = r.get(0)?;
    let story: String = r.get(1)?;
    let claim_id: i64 = r.get(2)?;
    let run: String = r.get(3)?;
    let turn: String = r.get(4)?;
    let session: String = r.get(5)?;
    let harness: String = r.get(6)?;
    let model: String = r.get(7)?;
    let worktree: String = r.get(8)?;
    let mode_s: String = r.get(9)?;
    let last_hb: i64 = r.get(10)?;
    let expires_at: i64 = r.get(11)?;
    let beat_seq: i64 = r.get(12)?;
    let last_beat_model: Option<String> = r.get(13)?;
    Ok((|| {
        Ok(LiveClaimRow {
            epoch,
            story,
            claim_id,
            run,
            turn,
            session,
            harness,
            model,
            worktree,
            lease_mode: LeaseMode::parse_str(&mode_s)?,
            last_heartbeat_at: last_hb,
            expires_at,
            beat_seq: u64::try_from(beat_seq).unwrap_or(0),
            last_beat_model,
        })
    })())
}

/// Revokes any remaining live claims whose stories became archived, done, or blocked after commit.
pub fn revoke_ineligible_claims_tx(
    tx: &Transaction<'_>,
    epoch: i64,
    snap_hash: &[u8; 32],
    now_secs: i64,
    tickets: &BTreeMap<String, crate::core::tickets::TicketRecord>,
    blocked_stories: &BTreeSet<String>,
) -> Result<u32, DomainError> {
    let mut to_revoke = Vec::new();
    {
        let mut stmt = tx
            .prepare(
                "SELECT story, claim_id, run, turn, session, harness, model, worktree, last_heartbeat_at, beat_seq
                 FROM claim_heads WHERE epoch = ?1",
            )
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed scanning claims"))?;
        let rows = stmt
            .query_map(params![epoch], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, i64>(8)?,
                    r.get::<_, i64>(9)?,
                ))
            })
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed querying claims"))?;
        for row in rows {
            let item =
                row.map_err(|_| DomainError::new(ErrorCode::IoError, "claim decode failed"))?;
            let eligible = tickets.get(&item.0).is_some_and(|t| {
                t.kind == TicketKind::Story
                    && t.status != Some(StoryStatus::Done)
                    && !blocked_stories.contains(&item.0)
            });
            if !eligible {
                to_revoke.push(item);
            }
        }
    }
    let revoked_count = u32::try_from(to_revoke.len()).unwrap_or(u32::MAX);
    for (story, claim_id, run, turn, session, harness, model, worktree, last_hb, beat_seq) in
        to_revoke
    {
        tx.execute(
            "INSERT INTO activity_events (
                kind, at, snapshot, story, epoch, claim_id, run, turn, session, harness, model, worktree, last_heartbeat_at, beat_count
             ) VALUES ('revoked', ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            params![
                now_secs,
                snap_hash.as_slice(),
                story,
                epoch,
                claim_id,
                run,
                turn,
                session,
                harness,
                model,
                worktree,
                last_hb,
                beat_seq,
            ],
        )
        .map_err(|_| DomainError::new(ErrorCode::IoError, "failed recording revoked event"))?;
        delete_claim_head_tx(tx, epoch, &story)?;
    }
    Ok(revoked_count)
}
