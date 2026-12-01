//! SF2: v1.6 `status` inputs: draft and dispute counts over HEAD's active memories, plus the
//! effective project settings.

use rusqlite::{Connection, params};

use crate::contract::{DomainError, Settings, VerificationStatus};
use crate::core::activity::ReviewQueueCounts;
use crate::store::ledger::load_head_snapshot_tx;
use crate::store::ledger_sets::{IdSetKind, load_id_set_map};
use crate::store::map_sqlite_read_err;
use crate::store::settings_store::load_settings_tx;

/// Counts HEAD's active drafts and disputed memories and loads the effective settings.
/// Expiry is judged at `as_of` with boot's rule (`expiresAt <= asOf`).
pub(crate) fn load_v16_status_tx(
    conn: &Connection,
    as_of: i64,
) -> Result<(ReviewQueueCounts, Settings), DomainError> {
    let head = load_head_snapshot_tx(conn)?;
    let (active, _) = load_id_set_map(conn, IdSetKind::ActiveMemory, &head.active_memory_set)?;
    let mut stmt = conn
        .prepare_cached(
            "SELECT draft, expires_at, verification_status FROM memory_rev WHERE rev = ?1",
        )
        .map_err(|e| map_sqlite_read_err(&e, "failed preparing status counter query"))?;
    let mut counts = ReviewQueueCounts::default();
    for rev in active.values() {
        let (draft, expires_at, verification) = stmt
            .query_row(params![rev.as_slice()], |r| {
                Ok((
                    r.get::<_, bool>(0)?,
                    r.get::<_, Option<i64>>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| map_sqlite_read_err(&e, "missing active memory_rev row"))?;
        let expired = expires_at.is_some_and(|exp| exp <= as_of);
        let disputed = verification == VerificationStatus::Disputed.as_str();
        counts.drafts += u64::from(draft);
        counts.expired_drafts += u64::from(draft && expired);
        counts.disputed_memories += u64::from(disputed);
    }
    Ok((counts, load_settings_tx(conn)?))
}
