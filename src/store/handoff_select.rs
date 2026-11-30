//! Handoff selection reads: the winning boot and story checkpoints, plus the open count and latest
//! timestamp reported by `engram status`.

use rusqlite::{Connection, OptionalExtension, params};

use crate::contract::{DomainError, HandoffItem, format_utc_timestamp};
use crate::core::heat::{BootHandoffCandidate, BootScope};
use crate::store::handoff_store::{SELECT_HANDOFF_COLS, decode_handoff_row, decode_json_vec};
use crate::store::ledger::load_current_epoch_tx;
use crate::store::map_sqlite_read_err;

/// Selects the newest unresolved current-epoch scope-matching handoff ID first, then fetches
/// only the rich boot-hint fields for that single winning row (never loading `notes`).
pub fn load_latest_open_handoff_candidate_tx(
    conn: &Connection,
    epoch: i64,
    scope: &BootScope,
) -> Result<Option<BootHandoffCandidate>, DomainError> {
    let Some(winning_id) = select_latest_open_handoff_id_tx(conn, epoch, scope)? else {
        return Ok(None);
    };
    let row = conn
        .query_row(
            "SELECT handoff_id, created_at, story, branch, summary, next_steps_json, verification
             FROM handoffs
             WHERE handoff_id = ?1",
            params![winning_id],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, Option<String>>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, Option<String>>(6)?,
                ))
            },
        )
        .optional()
        .map_err(|e| map_sqlite_read_err(&e, "failed loading winning boot handoff row"))?;
    let Some((id, created_at, story, branch, summary, next_steps_s, verification)) = row else {
        return Ok(None);
    };
    Ok(Some(BootHandoffCandidate {
        id: id.to_string(),
        at: format_utc_timestamp(created_at),
        story,
        branch,
        summary,
        next_steps: decode_json_vec(&next_steps_s)?,
        verification,
    }))
}

fn select_latest_open_handoff_id_tx(
    conn: &Connection,
    epoch: i64,
    scope: &BootScope,
) -> Result<Option<i64>, DomainError> {
    match scope {
        BootScope::Global => conn
            .query_row(
                "SELECT handoff_id FROM handoffs
                 WHERE epoch = ?1 AND resolved_at IS NULL
                 ORDER BY handoff_id DESC LIMIT 1",
                params![epoch],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| map_sqlite_read_err(&e, "failed selecting global boot handoff id")),
        BootScope::Story { story_id } => conn
            .query_row(
                "SELECT handoff_id FROM handoffs
                 WHERE epoch = ?1 AND story = ?2 AND resolved_at IS NULL
                 ORDER BY handoff_id DESC LIMIT 1",
                params![epoch, story_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| map_sqlite_read_err(&e, "failed selecting story boot handoff id")),
        BootScope::Epic { epic_id, story_ids } => {
            let mut stmt = conn
                .prepare(
                    "SELECT handoff_id, story FROM handoffs
                     WHERE epoch = ?1 AND resolved_at IS NULL AND story IS NOT NULL
                     ORDER BY handoff_id DESC",
                )
                .map_err(|e| {
                    map_sqlite_read_err(&e, "failed preparing epic boot handoff id scan")
                })?;
            let rows = stmt
                .query_map(params![epoch], |r| {
                    Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
                })
                .map_err(|e| map_sqlite_read_err(&e, "failed running epic boot handoff id scan"))?;
            for row in rows {
                let (id, story) =
                    row.map_err(|e| map_sqlite_read_err(&e, "failed decoding boot handoff id"))?;
                if story == *epic_id || story_ids.contains(&story) {
                    return Ok(Some(id));
                }
            }
            Ok(None)
        }
    }
}

/// Picks the newest open current-epoch handoff whose story and branch match exactly (NULL = NULL)
/// and whose session equals `session` or, when present, `continues`; `None` means nothing matches.
pub fn select_supersede_target_tx(
    conn: &Connection,
    story: Option<&str>,
    branch: Option<&str>,
    session: Option<&str>,
    continues: Option<&str>,
) -> Result<Option<i64>, DomainError> {
    let epoch = load_current_epoch_tx(conn)?;
    conn.query_row(
        "SELECT handoff_id FROM handoffs
         WHERE epoch = ?1 AND resolved_at IS NULL AND story IS ?2 AND branch IS ?3
           AND (session IS ?4 OR (?5 IS NOT NULL AND session IS ?5))
         ORDER BY handoff_id DESC LIMIT 1",
        params![epoch, story, branch, session, continues],
        |r| r.get(0),
    )
    .optional()
    .map_err(|e| map_sqlite_read_err(&e, "failed selecting supersede-latest handoff id"))
}

/// Counts open (unresolved) handoffs in the active epoch for `engram status`.
pub fn count_open_handoffs_tx(conn: &Connection, epoch: i64) -> Result<u64, DomainError> {
    let n: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM handoffs WHERE epoch = ?1 AND resolved_at IS NULL",
            params![epoch],
            |r| r.get(0),
        )
        .map_err(|e| map_sqlite_read_err(&e, "failed counting open handoffs"))?;
    Ok(u64::try_from(n).unwrap_or(0))
}

/// Returns the UTC unix timestamp of the most recent handoff record for `engram status`.
pub fn latest_handoff_at_tx(conn: &Connection) -> Result<Option<i64>, DomainError> {
    conn.query_row("SELECT MAX(created_at) FROM handoffs", [], |r| r.get(0))
        .map_err(|e| map_sqlite_read_err(&e, "failed querying latest handoff timestamp"))
}

/// Loads the newest handoff for `story` in `epoch`, preferring unresolved checkpoints.
pub(crate) fn load_latest_story_handoff_tx(
    conn: &Connection,
    epoch: i64,
    story: &str,
    head_hash: &[u8; 32],
) -> Result<Option<HandoffItem>, DomainError> {
    let sql = format!(
        "{SELECT_HANDOFF_COLS}
         WHERE epoch = ?1 AND story = ?2
         ORDER BY (resolved_at IS NOT NULL) ASC, handoff_id DESC
         LIMIT 1"
    );
    conn.query_row(&sql, params![epoch, story], |r| {
        decode_handoff_row(r, head_hash)
    })
    .optional()
    .map_err(|e| map_sqlite_read_err(&e, "failed querying latest story handoff"))?
    .transpose()
}
