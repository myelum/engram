//! Memory commit change handlers (`memory.put`, `memory.touch`, `memory.archive`, `memory.restore`),
//! revision preimage reconstruction, link validation, and commit-time pin admission.

use std::collections::BTreeMap;

use rusqlite::{OptionalExtension, Transaction, params};

use crate::contract::{
    BootHotItem, ChangeOp, DomainError, ErrorCode, ErrorDetails, MemoryKind, OutcomeCounts,
    PIN_ADMISSION_MAX_BYTES, PIN_ADMISSION_MAX_TOKENS, check_pin_admission, parse_utc_timestamp,
};
use crate::core::heat::PIN_HEAT;
use crate::core::ledger::{MemoryRevPreimage, bucket_index};
use crate::store::ledger::decode_hex_hash;
use crate::store::ledger_commit::CommitMutState;
use crate::store::ledger_sets::{
    StoredMemoryRev, insert_memory_rev, intern_memory_text, load_memory_rev,
};

/// Applies `memory.touch`, `memory.archive`, and `memory.restore` commit changes.
pub(crate) fn apply_memory_lifecycle(
    tx: &Transaction<'_>,
    op: &ChangeOp,
    now_secs: i64,
    st: &mut CommitMutState<'_>,
) -> Result<(), DomainError> {
    match op {
        ChangeOp::MemoryTouch { id } => {
            let prev_rev =
                st.active_map.get(id).copied().ok_or_else(|| {
                    DomainError::new(ErrorCode::NotFound, "active memory not found")
                })?;
            let prev = load_memory_rev(tx, &prev_rev)?;
            let rev = insert_memory_rev(
                tx,
                &preimage_from_stored(&prev, false, now_secs),
                prev.text_id,
            )?;
            st.active_map.insert(id.clone(), rev);
            st.touched_active.insert(bucket_index(id));
            st.applied.memories_touched = st.applied.memories_touched.saturating_add(1);
        }
        ChangeOp::MemoryArchive { id } => {
            let prev_rev = st
                .active_map
                .remove(id)
                .ok_or_else(|| DomainError::new(ErrorCode::NotFound, "active memory not found"))?;
            let prev = load_memory_rev(tx, &prev_rev)?;
            let rev = insert_memory_rev(
                tx,
                &preimage_from_stored(&prev, true, prev.last_touch),
                prev.text_id,
            )?;
            let bidx = bucket_index(id);
            st.archived
                .ensure_bucket_mut(tx, bidx)?
                .insert(id.clone(), rev);
            st.touched_active.insert(bidx);
            st.touched_archived.insert(bidx);
            st.applied.memories_archived = st.applied.memories_archived.saturating_add(1);
        }
        ChangeOp::MemoryRestore { id } => {
            let bidx = bucket_index(id);
            let prev_rev = st
                .archived
                .ensure_bucket_mut(tx, bidx)?
                .remove(id)
                .ok_or_else(|| {
                    DomainError::new(ErrorCode::NotFound, "archived memory not found")
                })?;
            let prev = load_memory_rev(tx, &prev_rev)?;
            // Spec 103 & 135: restore reactivates the same observation without reheating lastTouch.
            let rev = insert_memory_rev(
                tx,
                &preimage_from_stored(&prev, false, prev.last_touch),
                prev.text_id,
            )?;
            st.active_map.insert(id.clone(), rev);
            st.touched_active.insert(bidx);
            st.touched_archived.insert(bidx);
            st.applied.memories_restored = st.applied.memories_restored.saturating_add(1);
        }
        _ => {}
    }
    Ok(())
}

/// Applies a `memory.put` commit change after checking archive status and revision links.
pub(crate) fn apply_memory_put(
    tx: &Transaction<'_>,
    op: &ChangeOp,
    now_secs: i64,
    st: &mut CommitMutState<'_>,
) -> Result<(), DomainError> {
    let ChangeOp::MemoryPut {
        id,
        kind,
        text,
        pinned,
        story,
        origin,
        verification_status,
        evidence,
        supersedes,
        contradicts,
        scope_paths,
        title,
        extra_evidence,
        draft,
        expires_at,
        session,
        predicate,
    } = op
    else {
        return Ok(());
    };
    if st.archived.contains(tx, id)? {
        return Err(DomainError::new(
            ErrorCode::InvalidTransition,
            "memory is archived; use memory.restore explicitly",
        ));
    }
    let expires_at_secs = match expires_at {
        Some(exp) => {
            let secs = parse_utc_timestamp(exp, "memory.expiresAt")?;
            if secs <= now_secs {
                return Err(DomainError::new(
                    ErrorCode::InvalidInput,
                    "expiresAt is in the past",
                ));
            }
            Some(secs)
        }
        None => None,
    };
    verify_revision_links_exist(tx, supersedes, contradicts)?;
    let (text_id, text_hash) = intern_memory_text(tx, text)?;
    let rev = insert_memory_rev(
        tx,
        &MemoryRevPreimage {
            id: id.clone(),
            kind: *kind,
            text_hash,
            story: story.clone(),
            archived: false,
            pinned: *pinned,
            last_touch: now_secs,
            origin: origin.clone(),
            verification_status: *verification_status,
            evidence: evidence.clone(),
            supersedes: supersedes.clone(),
            contradicts: contradicts.clone(),
            scope_paths: crate::core::ledger::normalize_scope_paths(scope_paths),
            title: title.clone(),
            extra_evidence: extra_evidence.clone(),
            draft: *draft,
            expires_at: expires_at_secs,
            session: session.clone(),
            outcomes: OutcomeCounts::default(),
            predicate: predicate.clone(),
        },
        text_id,
    )?;
    st.active_map.insert(id.clone(), rev);
    st.touched_active.insert(bucket_index(id));
    st.applied.memories_put = st.applied.memories_put.saturating_add(1);
    Ok(())
}

/// Applies `memory.pin`: a new revision of an active memory that differs only in `pinned` and
/// `last_touch`. The owner pin policy has already run for the whole commit.
pub(crate) fn apply_memory_pin(
    tx: &Transaction<'_>,
    op: &ChangeOp,
    now_secs: i64,
    st: &mut CommitMutState<'_>,
) -> Result<(), DomainError> {
    let ChangeOp::MemoryPin { id, pinned } = op else {
        return Ok(());
    };
    let prev_rev = st
        .active_map
        .get(id)
        .copied()
        .ok_or_else(|| DomainError::new(ErrorCode::NotFound, "active memory not found"))?;
    let prev = load_memory_rev(tx, &prev_rev)?;
    if prev.draft {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            "drafts cannot be pinned",
        ));
    }
    let mut next = preimage_from_stored(&prev, false, now_secs);
    next.pinned = *pinned;
    let rev = insert_memory_rev(tx, &next, prev.text_id)?;
    st.active_map.insert(id.clone(), rev);
    st.touched_active.insert(bucket_index(id));
    st.applied.memories_touched = st.applied.memories_touched.saturating_add(1);
    Ok(())
}

/// Rejects `memory.outcome` until the outcome-tracking slice implements it.
pub(crate) fn apply_memory_outcome() -> Result<(), DomainError> {
    Err(DomainError::new(
        ErrorCode::InvalidInput,
        "memory.outcome is not available yet",
    ))
}

/// Rejects `memory.promote` until the promotion slice implements it.
pub(crate) fn apply_memory_promote() -> Result<(), DomainError> {
    Err(DomainError::new(
        ErrorCode::InvalidInput,
        "memory.promote is not available yet",
    ))
}

/// Converts a hydrated `StoredMemoryRev` back into its canonical hash preimage.
#[must_use]
pub fn preimage_from_stored(
    m: &StoredMemoryRev,
    archived: bool,
    last_touch: i64,
) -> MemoryRevPreimage {
    MemoryRevPreimage {
        id: m.id.clone(),
        kind: m.kind,
        text_hash: m.text_hash,
        story: m.story.clone(),
        archived,
        pinned: m.pinned,
        last_touch,
        origin: m.origin.clone(),
        verification_status: m.verification_status,
        evidence: m.evidence.clone(),
        supersedes: m.supersedes.clone(),
        contradicts: m.contradicts.clone(),
        scope_paths: m.scope_paths.clone(),
        title: m.title.clone(),
        extra_evidence: m.extra_evidence.clone(),
        draft: m.draft,
        expires_at: m.expires_at,
        session: m.session.clone(),
        outcomes: m.outcomes,
        predicate: m.predicate.clone(),
    }
}

fn verify_revision_links_exist(
    tx: &Transaction<'_>,
    supersedes: &[String],
    contradicts: &[String],
) -> Result<(), DomainError> {
    for rev_hex in supersedes.iter().chain(contradicts.iter()) {
        let rev_hash = decode_hex_hash(rev_hex)?;
        let exists: Option<i64> = tx
            .query_row(
                "SELECT 1 FROM memory_rev WHERE rev = ?1",
                params![rev_hash.as_slice()],
                |r| r.get(0),
            )
            .optional()
            .map_err(|_| DomainError::new(ErrorCode::IoError, "revision link lookup failed"))?;
        if exists.is_none() {
            return Err(DomainError::new(
                ErrorCode::NotFound,
                "referenced memory revision does not exist",
            ));
        }
    }
    Ok(())
}

/// Enforces the commit-time global pin token and byte admission ceiling.
pub(crate) fn validate_pins_on_commit(
    tx: &Transaction<'_>,
    active_map: &BTreeMap<String, [u8; 32]>,
) -> Result<(), DomainError> {
    let mut pins: Vec<BootHotItem> = Vec::new();
    for rev in active_map.values() {
        let m = load_memory_rev(tx, rev)?;
        if !m.pinned || !m.scope_paths.is_empty() {
            continue;
        }
        let path = (m.kind == MemoryKind::File)
            .then(|| m.evidence.as_ref().map(|e| e.path.clone()))
            .flatten();
        pins.push(BootHotItem {
            id: m.id,
            kind: m.kind,
            text: m.text,
            heat: PIN_HEAT,
            path,
            title: None,
            pinned: false,
            origin: None,
            verification_status: None,
            contradicted_by: Vec::new(),
            legacy_text: None,
        });
    }
    pins.sort_by(|a, b| a.id.as_bytes().cmp(b.id.as_bytes()));
    check_pin_admission(&pins).map_err(|needed| {
        DomainError::new(
            ErrorCode::PinLimit,
            format!(
                "active pins exceed commit-time admission limit ({PIN_ADMISSION_MAX_TOKENS} tokens / {PIN_ADMISSION_MAX_BYTES} bytes)"
            ),
        )
        .with_details(ErrorDetails {
            needed_tokens: Some(needed.tokens),
            needed_bytes: Some(needed.bytes),
            ..ErrorDetails::default()
        })
    })?;
    Ok(())
}
