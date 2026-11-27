//! L2 cursor validation, live-file blob verification, and fixed-envelope helpers.

use std::path::Path;

use crate::contract::{
    Coverage, CursorPayload, DomainError, EffectiveBudget, EnvelopeOk, ErrorCode, ErrorDetails,
    RecallData, SkippedCounts, WIRE_VERSION, decode_cursor, encode_cursor, encode_envelope_with_lf,
    fits,
};
use crate::source::git::{GitWorktreeInfo, hash_working_blob};
use crate::source::paths::{
    FileSkipReason, VerifiedFileRead, read_confined_file, resolve_confined_spelling,
};
use crate::store::cache::WorktreeCache;

/// Validates an optional `index` discovery cursor against the current cache incarnation.
pub(super) fn validate_index_cursor(
    cursor: Option<&str>,
    incarnation: &str,
) -> Result<Option<String>, DomainError> {
    let Some(tok) = cursor else {
        return Ok(None);
    };
    let parsed = decode_cursor(tok)
        .map_err(|_| DomainError::new(ErrorCode::StaleCursor, "invalid index cursor"))?;
    if parsed.op != "index" || parsed.incarnation.as_deref() != Some(incarnation) {
        return Err(DomainError::new(
            ErrorCode::StaleCursor,
            "index cursor stale for current cache incarnation",
        ));
    }
    Ok(Some(parsed.key))
}

/// Encodes an opaque `index` continuation cursor bound to `(incarnation, last_path)`.
pub(super) fn build_index_cursor(
    incarnation: String,
    last_path: String,
) -> Result<String, DomainError> {
    encode_cursor(&CursorPayload {
        v: 1,
        op: "index".to_owned(),
        filter_hash: "all".to_owned(),
        snapshot: None,
        as_of: None,
        incarnation: Some(incarnation),
        generation: None,
        epoch: None,
        key: last_path,
    })
    .map_err(|_| DomainError::new(ErrorCode::InternalError, "cursor encode failed"))
}

/// Validates an optional global `recall` cursor against `(filter_hash, incarnation, generation)`.
pub(super) fn validate_recall_cursor(
    cursor: Option<&str>,
    cache: &WorktreeCache,
    filter_hash: &str,
) -> Result<Option<usize>, DomainError> {
    let Some(tok) = cursor else {
        return Ok(None);
    };
    let meta = cache.read_meta()?;
    let parsed = decode_cursor(tok)
        .map_err(|_| DomainError::new(ErrorCode::StaleCursor, "invalid recall cursor"))?;
    if parsed.op != "recall"
        || parsed.filter_hash != filter_hash
        || parsed.incarnation.as_deref() != Some(meta.incarnation.as_str())
        || parsed.generation != Some(meta.generation)
    {
        return Err(DomainError::new(
            ErrorCode::StaleCursor,
            "recall cursor stale; cache generation changed",
        ));
    }
    let idx = parsed
        .key
        .parse::<usize>()
        .map_err(|_| DomainError::new(ErrorCode::StaleCursor, "invalid recall cursor offset"))?;
    Ok(Some(idx))
}

/// Validates a path-scoped `outline`/`recall` cursor against `(filter_hash, live_blob)`.
pub(super) fn validate_blob_cursor(
    cursor: Option<&str>,
    expected_filter: &str,
    expected_blob: &str,
) -> Result<Option<usize>, DomainError> {
    let Some(tok) = cursor else {
        return Ok(None);
    };
    let parsed = decode_cursor(tok)
        .map_err(|_| DomainError::new(ErrorCode::StaleCursor, "invalid cursor"))?;
    if parsed.filter_hash != expected_filter || parsed.snapshot.as_deref() != Some(expected_blob) {
        return Err(DomainError::new(
            ErrorCode::StaleCursor,
            "cursor stale; file blob or filters changed",
        ));
    }
    let idx = parsed
        .key
        .parse::<usize>()
        .map_err(|_| DomainError::new(ErrorCode::StaleCursor, "invalid cursor key"))?;
    Ok(Some(idx))
}

/// Reads a root-confined source file, retrying once if a concurrent modification raced.
pub(super) fn read_live_with_retry(
    root: &Path,
    rel_path: &str,
) -> Result<VerifiedFileRead, FileSkipReason> {
    match read_confined_file(root, rel_path, true) {
        Err(FileSkipReason::Raced) => read_confined_file(root, rel_path, true),
        other => other,
    }
}

/// Verifies exact OS path spelling and computes the live working-byte blob digest.
pub(super) fn verify_live_blob(
    root: &Path,
    git: &GitWorktreeInfo,
    rel_path: &str,
) -> Result<String, FileSkipReason> {
    let (_, exact) = resolve_confined_spelling(root, rel_path)?;
    if exact != rel_path {
        return Err(FileSkipReason::Missing);
    }
    let read = read_live_with_retry(root, rel_path)?;
    Ok(hash_working_blob(git.blob_alg, &read.bytes))
}

/// Convenience helper returning `Some(blob)` only when the exact live path verifies cleanly.
pub(super) fn live_blob_for_path(
    root: &Path,
    git: &GitWorktreeInfo,
    rel_path: &str,
) -> Option<String> {
    verify_live_blob(root, git, rel_path).ok()
}

/// Encodes an empty `RecallData` response with `Coverage::Partial`.
pub(super) fn empty_partial_recall(
    skipped: SkippedCounts,
    budget: EffectiveBudget,
) -> Result<String, DomainError> {
    encode_fixed_envelope(
        &RecallData {
            items: Vec::new(),
            coverage: Coverage::Partial,
            skipped,
            next_cursor: None,
        },
        budget,
    )
}

/// Encodes an empty `RecallData` response with `Coverage::Verified`.
pub(super) fn empty_verified_recall(
    skipped: SkippedCounts,
    budget: EffectiveBudget,
) -> Result<String, DomainError> {
    encode_fixed_envelope(
        &RecallData {
            items: Vec::new(),
            coverage: Coverage::Verified,
            skipped,
            next_cursor: None,
        },
        budget,
    )
}

/// Encodes a fixed non-truncated success envelope and verifies budget admission.
pub(super) fn encode_fixed_envelope<T: serde::Serialize>(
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
        .map_err(|_| DomainError::new(ErrorCode::InternalError, "response encode failed"))?;
    if !fits(meas, budget) {
        return Err(DomainError::new(
            ErrorCode::BudgetTooSmall,
            "response exceeds requested budget",
        )
        .with_details(ErrorDetails {
            needed_tokens: Some(meas.tokens),
            needed_bytes: Some(meas.bytes),
            ..ErrorDetails::default()
        }));
    }
    Ok(encoded)
}
