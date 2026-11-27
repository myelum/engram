//! Pure lease liveness, fencing, heartbeat sequence, and clock-skew state machine.

use crate::contract::{
    ClaimState, DomainError, ErrorCode, ErrorDetails, LeaseMode, format_utc_timestamp,
};

/// Live mutable row stored in `claim_heads` for `(epoch, story)`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LiveClaimRow {
    pub epoch: i64,
    pub story: String,
    pub claim_id: i64,
    pub run: String,
    pub turn: String,
    pub session: String,
    pub harness: String,
    pub model: String,
    pub worktree: String,
    pub lease_mode: LeaseMode,
    pub last_heartbeat_at: i64,
    pub expires_at: i64,
    pub beat_seq: u64,
    pub last_beat_model: Option<String>,
}

/// Decision produced by evaluating a new `claim` attempt against an optional existing head row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ClaimDecision {
    /// No active row existed; grant immediately.
    GrantFresh,
    /// An existing fence expired (`now >= expires_at`); emit `expired(old_claim_id)` then grant.
    ExpireAndGrant { expired_claim_id: i64 },
}

/// Evaluates whether a new `claim` can acquire `(epoch, story)` at `now_secs`.
pub fn evaluate_claim_acquisition(
    existing: Option<&LiveClaimRow>,
    now_secs: i64,
) -> Result<ClaimDecision, DomainError> {
    let Some(row) = existing else {
        return Ok(ClaimDecision::GrantFresh);
    };
    if now_secs < row.last_heartbeat_at {
        return Err(DomainError::new(
            ErrorCode::ClockSkew,
            "system clock moved behind last heartbeat; takeover frozen until clock recovers or operator revokes",
        ));
    }
    if now_secs < row.expires_at {
        return Err(
            DomainError::new(ErrorCode::AlreadyClaimed, "story is currently claimed").with_details(
                ErrorDetails {
                    holder: Some(format!("{}:{}", row.harness, row.session)),
                    expires_at: Some(format_utc_timestamp(row.expires_at)),
                    ..ErrorDetails::default()
                },
            ),
        );
    }
    Ok(ClaimDecision::ExpireAndGrant {
        expired_claim_id: row.claim_id,
    })
}

/// Decision produced by evaluating a `heartbeat` against the live row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HeartbeatDecision {
    /// Exact replay of the last accepted beat sequence without extending TTL.
    ReplayWithoutExtend { expires_at: i64 },
    /// Accepted next monotonic sequence; updates expiry and optionally emits `model_changed`.
    Advance {
        new_expires_at: i64,
        new_model: String,
        model_changed: bool,
    },
}

/// Evaluates a `heartbeat` transition (`ARCHITECTURE.md:113, 115`).
///
/// Precedence:
/// 1. Row must exist and match `(claim_id, run)`.
/// 2. Backward clock jump (`now < last_heartbeat_at`) freezes renewal (`ClockSkew`).
/// 3. Expiry check (`now >= expires_at`) runs **before** sequence replay (`LeaseLost`).
/// 4. `beat_seq == row.beat_seq` replays only if payload model matches, without extending TTL.
/// 5. `beat_seq == row.beat_seq + 1` advances expiry by `lease_mode.ttl_seconds()`.
/// 6. Any older or skipped sequence is rejected.
pub fn evaluate_heartbeat(
    existing: Option<&LiveClaimRow>,
    claim_id: i64,
    run: &str,
    beat_seq: u64,
    incoming_model: Option<&str>,
    now_secs: i64,
) -> Result<HeartbeatDecision, DomainError> {
    let Some(row) = existing else {
        return Err(DomainError::new(
            ErrorCode::LeaseLost,
            "claim does not exist in current epoch",
        ));
    };
    if row.claim_id != claim_id || row.run != run {
        return Err(DomainError::new(
            ErrorCode::LeaseLost,
            "claim fence or run does not match current holder",
        ));
    }
    if now_secs < row.last_heartbeat_at {
        return Err(DomainError::new(
            ErrorCode::ClockSkew,
            "system clock moved behind last heartbeat; renewal frozen",
        ));
    }
    if now_secs >= row.expires_at {
        return Err(DomainError::new(
            ErrorCode::LeaseLost,
            "claim lease has expired",
        ));
    }
    let normalized_model = incoming_model
        .map(str::to_owned)
        .unwrap_or_else(|| "unknown".to_owned());

    if beat_seq == row.beat_seq {
        if row.last_beat_model.as_deref() == Some(normalized_model.as_str()) {
            return Ok(HeartbeatDecision::ReplayWithoutExtend {
                expires_at: row.expires_at,
            });
        }
        return Err(DomainError::new(
            ErrorCode::IdempotencyMismatch,
            "replayed beatSeq carries a different model payload",
        ));
    }

    if beat_seq != row.beat_seq.saturating_add(1) {
        return Err(DomainError::new(
            ErrorCode::InvalidTransition,
            "heartbeat beatSeq must advance monotonically by 1",
        ));
    }

    let model_changed = row.model != normalized_model;
    let new_expires_at = now_secs + row.lease_mode.ttl_seconds();
    Ok(HeartbeatDecision::Advance {
        new_expires_at,
        new_model: normalized_model,
        model_changed,
    })
}

/// Validates an explicit `release` or atomic `commit.releaseClaim` against an unexpired fence.
pub fn validate_fenced_release(
    existing: Option<&LiveClaimRow>,
    claim_id: i64,
    run: &str,
    now_secs: i64,
) -> Result<(), DomainError> {
    let Some(row) = existing else {
        return Err(DomainError::new(
            ErrorCode::LeaseLost,
            "claim does not exist in current epoch",
        ));
    };
    if row.claim_id != claim_id || row.run != run {
        return Err(DomainError::new(
            ErrorCode::LeaseLost,
            "claim fence or run does not match current holder",
        ));
    }
    if now_secs < row.last_heartbeat_at {
        return Err(DomainError::new(
            ErrorCode::ClockSkew,
            "system clock moved behind last heartbeat",
        ));
    }
    if now_secs >= row.expires_at {
        return Err(DomainError::new(
            ErrorCode::LeaseLost,
            "claim lease has already expired",
        ));
    }
    Ok(())
}

/// Computes live claim state (`active` vs `stale`) at observation time `observed_at`.
#[must_use]
pub const fn compute_claim_state(expires_at: i64, observed_at: i64) -> ClaimState {
    if observed_at < expires_at {
        ClaimState::Active
    } else {
        ClaimState::Stale
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_claim(last_hb: i64, exp: i64) -> LiveClaimRow {
        LiveClaimRow {
            epoch: 1,
            story: "S42".to_owned(),
            claim_id: 81,
            run: "550e8400-e29b-41d4-a716-446655440000".to_owned(),
            turn: "t1".to_owned(),
            session: "sess-1".to_owned(),
            harness: "pi".to_owned(),
            model: "qwen4-max".to_owned(),
            worktree: "wt1".to_owned(),
            lease_mode: LeaseMode::Timer,
            last_heartbeat_at: last_hb,
            expires_at: exp,
            beat_seq: 1,
            last_beat_model: Some("qwen4-max".to_owned()),
        }
    }

    #[test]
    fn expiry_beats_heartbeat_replay_and_clock_skew_freezes_takeover() {
        let row = sample_claim(1000, 1090);
        // Duplicate beat while live -> replay without extend.
        assert_eq!(
            evaluate_heartbeat(Some(&row), 81, &row.run, 1, Some("qwen4-max"), 1050).unwrap(),
            HeartbeatDecision::ReplayWithoutExtend { expires_at: 1090 }
        );
        // Duplicate beat AFTER expiry -> LeaseLost!
        assert_eq!(
            evaluate_heartbeat(Some(&row), 81, &row.run, 1, Some("qwen4-max"), 1090)
                .unwrap_err()
                .code,
            ErrorCode::LeaseLost
        );
        // Backward clock jump -> ClockSkew on heartbeat and takeover!
        assert_eq!(
            evaluate_heartbeat(Some(&row), 81, &row.run, 2, Some("qwen4-max"), 999)
                .unwrap_err()
                .code,
            ErrorCode::ClockSkew
        );
        assert_eq!(
            evaluate_claim_acquisition(Some(&row), 999)
                .unwrap_err()
                .code,
            ErrorCode::ClockSkew
        );
        // Takeover after expiry succeeds with ExpireAndGrant(81).
        assert_eq!(
            evaluate_claim_acquisition(Some(&row), 1091).unwrap(),
            ClaimDecision::ExpireAndGrant {
                expired_claim_id: 81
            }
        );
    }

    #[test]
    fn skipped_beat_rejected_and_model_change_flagged() {
        let row = sample_claim(1000, 1090);
        assert_eq!(
            evaluate_heartbeat(Some(&row), 81, &row.run, 3, Some("qwen4-max"), 1020)
                .unwrap_err()
                .code,
            ErrorCode::InvalidTransition
        );
        assert_eq!(
            evaluate_heartbeat(Some(&row), 81, &row.run, 2, Some("gpt-6.2-sol"), 1020).unwrap(),
            HeartbeatDecision::Advance {
                new_expires_at: 1110,
                new_model: "gpt-6.2-sol".to_owned(),
                model_changed: true,
            }
        );
    }
}
