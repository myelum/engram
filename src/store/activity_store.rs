//! SQLite storage for fenced live leases (`claim`, `heartbeat`, `release`, `claims`,
//! `activity`, and operator `revoke`).

use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};

use crate::contract::{
    ActivityArgs, ActivityData, ActivityEventItem, CanonicalValue, ClaimArgs, ClaimData,
    ClaimListItem, ClaimsArgs, ClaimsData, CursorPayload, DomainError, EffectiveBudget, EnvelopeOk,
    ErrorCode, ErrorDetails, HeartbeatArgs, HeartbeatData, LeaseMode, ReleaseArgs, ReleaseData,
    StoryStatus, TicketKind, WIRE_VERSION, canonical_obj, decode_cursor, encode_envelope_with_lf,
    fits, format_utc_timestamp, parse_nonneg_decimal_id, parse_positive_decimal_id, validate_limit,
};
use crate::core::activity::{
    ClaimDecision, HeartbeatDecision, LiveClaimRow, compute_claim_state,
    evaluate_claim_acquisition, evaluate_heartbeat, validate_fenced_release,
};
use crate::core::ledger::hash_domain;
use crate::store::ledger::{
    LedgerStore, enforce_storage_cap, load_current_epoch_tx, load_head_snapshot_tx,
    lookup_request_receipt, preflight_envelope, save_request_receipt, verify_receipt_fits,
};
use crate::store::ledger_read::{digest_filter, pack_paged_list};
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
    .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed reading claim_heads"))?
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
        now_secs: i64,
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

        self.run_write_tx(|tx| {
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
        now_secs: i64,
        budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        let claim_id = parse_positive_decimal_id(&args.claim_id, "claimId")?;
        let ledger_path = self.paths.ledger_db.clone();

        self.run_write_tx(|tx| {
            enforce_storage_cap(tx, &ledger_path)?;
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
        now_secs: i64,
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

        self.run_write_tx(|tx| {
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
                    kind, at, snapshot, story, epoch, claim_id, run, turn, session, harness, model, worktree, request_id, request_digest
                 ) VALUES ('released', ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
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
        now_secs: i64,
    ) -> Result<i64, DomainError> {
        self.run_write_tx(|tx| {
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
                    kind, at, snapshot, story, epoch, claim_id, run, turn, session, harness, model, worktree
                 ) VALUES ('revoked', ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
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
                ],
            )
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed logging revoked event"))?;
            let event_id = tx.last_insert_rowid();
            delete_claim_head_tx(tx, epoch, story)?;
            Ok(event_id)
        })
    }

    /// Lists current-epoch live/stale claims sorted by story ID (`ARCHITECTURE.md:51, 109`).
    pub fn claims(
        &mut self,
        args: &ClaimsArgs,
        now_secs: i64,
        budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        let limit = validate_limit(args.limit)?;
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Deferred)
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed starting claims read tx"))?;
        let epoch = load_current_epoch_tx(&tx)?;
        let state_label = args.state.map_or("", |s| match s {
            crate::contract::ClaimState::Active => "active",
            crate::contract::ClaimState::Stale => "stale",
        });
        let filter_hash = digest_filter(&[args.story.as_deref().unwrap_or(""), state_label]);
        let after_story = validate_claims_cursor(args.cursor.as_deref(), &filter_hash, epoch)?;
        let pairs = collect_filtered_claims(&tx, epoch, args, after_story.as_deref(), now_secs)?;
        let observed_at = format_utc_timestamp(now_secs);
        pack_paged_list(
            pairs,
            limit,
            budget,
            |key| CursorPayload {
                v: 1,
                op: "claims".to_owned(),
                filter_hash: filter_hash.clone(),
                snapshot: None,
                as_of: None,
                incarnation: None,
                generation: None,
                epoch: Some(epoch),
                key: key.to_owned(),
            },
            |items, next_cursor| ClaimsData {
                observed_at: observed_at.clone(),
                items,
                next_cursor,
            },
        )
    }

    /// Reads ascending committed transitions from `activity_events` (`ARCHITECTURE.md:52, 111`).
    pub fn activity(
        &mut self,
        args: &ActivityArgs,
        budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        let limit = validate_limit(args.limit)?;
        let after_id = match &args.after_event_id {
            Some(s) => parse_nonneg_decimal_id(s, "afterEventId")?,
            None => 0,
        };
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Deferred)
            .map_err(|_| DomainError::new(ErrorCode::IoError, "failed starting activity tx"))?;
        let fetch_limit = i64::try_from(limit + 1).unwrap_or(101);
        let events = load_activity_events_tx(&tx, after_id, args.story.as_deref(), fetch_limit)?;

        let more_beyond_limit = events.len() > limit;
        let capped: Vec<ActivityEventItem> = events.into_iter().take(limit).collect();
        if capped.is_empty() {
            let env = EnvelopeOk {
                v: WIRE_VERSION,
                ok: true,
                data: ActivityData {
                    items: Vec::new(),
                    next_after: after_id.to_string(),
                    has_more: false,
                },
                truncated: false,
            };
            let (encoded, meas) = encode_envelope_with_lf(&env).map_err(|_| {
                DomainError::new(ErrorCode::InternalError, "activity encode failed")
            })?;
            if !fits(meas, budget) {
                return Err(DomainError::new(
                    ErrorCode::BudgetTooSmall,
                    "empty activity envelope exceeds budget",
                ));
            }
            return Ok(encoded);
        }

        let total = capped.len();
        for take in (1..=total).rev() {
            let has_more = more_beyond_limit || take < total;
            let slice = capped[..take].to_vec();
            let next_after = slice[take - 1].event_id.clone();
            let env = EnvelopeOk {
                v: WIRE_VERSION,
                ok: true,
                data: ActivityData {
                    items: slice,
                    next_after,
                    has_more,
                },
                truncated: has_more,
            };
            let (encoded, meas) = encode_envelope_with_lf(&env).map_err(|_| {
                DomainError::new(ErrorCode::InternalError, "activity encode failed")
            })?;
            if fits(meas, budget) {
                return Ok(encoded);
            }
        }

        let single_env = EnvelopeOk {
            v: WIRE_VERSION,
            ok: true,
            data: ActivityData {
                items: vec![capped[0].clone()],
                next_after: capped[0].event_id.clone(),
                has_more: more_beyond_limit || total > 1,
            },
            truncated: more_beyond_limit || total > 1,
        };
        let (_, meas) = encode_envelope_with_lf(&single_env)
            .map_err(|_| DomainError::new(ErrorCode::InternalError, "activity encode failed"))?;
        Err(DomainError::new(
            ErrorCode::BudgetTooSmall,
            "next activity event exceeds budget",
        )
        .with_details(ErrorDetails {
            needed_tokens: Some(meas.tokens),
            needed_bytes: Some(meas.bytes),
            ..ErrorDetails::default()
        }))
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
            kind, at, snapshot, story, epoch, claim_id, run, turn, session, harness, model, worktree, expires_at
         ) VALUES ('expired', ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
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

fn validate_claims_cursor(
    cursor: Option<&str>,
    filter_hash: &str,
    epoch: i64,
) -> Result<Option<String>, DomainError> {
    let Some(tok) = cursor else {
        return Ok(None);
    };
    let parsed = decode_cursor(tok)
        .map_err(|_| DomainError::new(ErrorCode::StaleCursor, "invalid claims cursor"))?;
    if parsed.op != "claims" || parsed.filter_hash != filter_hash || parsed.epoch != Some(epoch) {
        return Err(DomainError::new(
            ErrorCode::StaleCursor,
            "claims cursor stale or mismatched with current epoch/filters",
        ));
    }
    Ok(Some(parsed.key))
}

fn collect_filtered_claims(
    conn: &Connection,
    epoch: i64,
    args: &ClaimsArgs,
    after_story: Option<&str>,
    now_secs: i64,
) -> Result<Vec<(String, ClaimListItem)>, DomainError> {
    let mut stmt = conn
        .prepare(
            "SELECT epoch, story, claim_id, run, turn, session, harness, model, worktree,
                    lease_mode, last_heartbeat_at, expires_at, beat_seq, last_beat_model
             FROM claim_heads WHERE epoch = ?1 ORDER BY story ASC",
        )
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed preparing claims query"))?;
    let rows = stmt
        .query_map(params![epoch], decode_claim_row)
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed running claims query"))?;
    let mut pairs = Vec::new();
    for row in rows {
        let c =
            row.map_err(|_| DomainError::new(ErrorCode::Corrupt, "claims row decode failed"))??;
        if args.story.as_deref().is_some_and(|st| c.story != st) {
            continue;
        }
        let state = compute_claim_state(c.expires_at, now_secs);
        if args.state.is_some_and(|want| state != want) {
            continue;
        }
        if after_story.is_some_and(|ak| c.story.as_str() <= ak) {
            continue;
        }
        let key = c.story.clone();
        pairs.push((
            key,
            ClaimListItem {
                story: c.story,
                claim_id: c.claim_id.to_string(),
                session: c.session,
                harness: c.harness,
                model: c.model,
                worktree: c.worktree,
                state,
                expires_at: format_utc_timestamp(c.expires_at),
            },
        ));
    }
    Ok(pairs)
}

fn verify_story_claimable_at_head(
    conn: &Connection,
    head: &crate::store::ledger::SnapshotHeader,
    story_id: &str,
) -> Result<(), DomainError> {
    let (ticket_map, _) = load_id_set_map(conn, IdSetKind::Ticket, &head.ticket_set)?;
    let rev = ticket_map.get(story_id).ok_or_else(|| {
        DomainError::new(
            ErrorCode::NotFound,
            format!("story '{story_id}' does not exist at HEAD"),
        )
    })?;
    let t = load_ticket_rev(conn, rev)?.record;
    if t.kind != TicketKind::Story {
        return Err(DomainError::new(
            ErrorCode::InvalidTransition,
            format!("'{story_id}' is an epic, not a claimable story"),
        ));
    }
    if t.status == Some(StoryStatus::Done) {
        return Err(DomainError::new(
            ErrorCode::InvalidTransition,
            format!("done story '{story_id}' cannot be claimed"),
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
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed checking blocked status"))?;
    if blocked.is_some() {
        return Err(DomainError::new(
            ErrorCode::InvalidTransition,
            format!("story '{story_id}' is blocked by unsatisfied prerequisites"),
        ));
    }
    Ok(())
}

fn load_activity_events_tx(
    conn: &Connection,
    after_id: i64,
    story_filter: Option<&str>,
    fetch_limit: i64,
) -> Result<Vec<ActivityEventItem>, DomainError> {
    let sql = if story_filter.is_some() {
        "SELECT event_id, kind, at, snapshot, story, epoch, claim_id, run, turn, session, harness, model, worktree, expires_at
         FROM activity_events WHERE event_id > ?1 AND story = ?2 ORDER BY event_id ASC LIMIT ?3"
    } else {
        "SELECT event_id, kind, at, snapshot, story, epoch, claim_id, run, turn, session, harness, model, worktree, expires_at
         FROM activity_events WHERE event_id > ?1 ORDER BY event_id ASC LIMIT ?2"
    };
    let mut stmt = conn
        .prepare(sql)
        .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed preparing activity query"))?;
    let rows = if let Some(st) = story_filter {
        stmt.query_map(params![after_id, st, fetch_limit], decode_activity_row)
    } else {
        stmt.query_map(params![after_id, fetch_limit], decode_activity_row)
    }
    .map_err(|_| DomainError::new(ErrorCode::Corrupt, "failed running activity query"))?;

    let mut items = Vec::new();
    for row in rows {
        items
            .push(row.map_err(|_| DomainError::new(ErrorCode::Corrupt, "activity decode failed"))?);
    }
    Ok(items)
}

fn decode_activity_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<ActivityEventItem> {
    let event_id: i64 = r.get(0)?;
    let kind: String = r.get(1)?;
    let at: i64 = r.get(2)?;
    let snapshot: Vec<u8> = r.get(3)?;
    let story: Option<String> = r.get(4)?;
    let epoch: i64 = r.get(5)?;
    let claim_id: Option<i64> = r.get(6)?;
    let run: Option<String> = r.get(7)?;
    let turn: Option<String> = r.get(8)?;
    let session: Option<String> = r.get(9)?;
    let harness: Option<String> = r.get(10)?;
    let model: Option<String> = r.get(11)?;
    let worktree: Option<String> = r.get(12)?;
    let expires_at: Option<i64> = r.get(13)?;
    Ok(ActivityEventItem {
        event_id: event_id.to_string(),
        kind,
        at: format_utc_timestamp(at),
        snapshot: hex::encode(snapshot),
        story,
        epoch: epoch.to_string(),
        claim_id: claim_id.map(|v| v.to_string()),
        run,
        turn,
        session,
        harness,
        model,
        worktree,
        expires_at: expires_at.map(format_utc_timestamp),
    })
}

fn decode_claim_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Result<LiveClaimRow, DomainError>> {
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
