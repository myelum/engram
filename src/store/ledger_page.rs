//! Shared bounded keyset-paginated list packing: filter digests, cursor validation and exact
//! budget-fitting page envelopes.

use sha2::{Digest, Sha256};

use crate::contract::{
    CursorPayload, DomainError, EffectiveBudget, EnvelopeMeasurement, EnvelopeOk, ErrorCode,
    ErrorDetails, MIN_BUDGET_BYTES, MIN_BUDGET_TOKENS, WIRE_VERSION, decode_cursor, encode_cursor,
    encode_envelope_with_lf, fits,
};

/// Computes a short deterministic filter digest for cursor binding.
#[must_use]
pub fn digest_filter(parts: &[&str]) -> String {
    let mut h = Sha256::new();
    for p in parts {
        h.update(p.as_bytes());
        h.update([0u8]);
    }
    hex::encode(h.finalize())[..16].to_owned()
}

/// Validates an optional opaque cursor against expected operation, filters, snapshot, and time.
pub fn validate_cursor_if_present(
    cursor: Option<&str>,
    expected_op: &str,
    expected_filter: &str,
    expected_snapshot: Option<&str>,
    expected_as_of: Option<i64>,
) -> Result<Option<String>, DomainError> {
    let Some(tok) = cursor else {
        return Ok(None);
    };
    let parsed = decode_cursor(tok)
        .map_err(|_| DomainError::new(ErrorCode::StaleCursor, "malformed or invalid cursor"))?;
    if parsed.op != expected_op
        || parsed.filter_hash != expected_filter
        || parsed.snapshot.as_deref() != expected_snapshot
        || parsed.as_of != expected_as_of
    {
        return Err(DomainError::new(
            ErrorCode::StaleCursor,
            "cursor does not match operation, filters, snapshot, or timestamp",
        ));
    }
    Ok(Some(parsed.key))
}

/// Packs a bounded keyset-paginated list envelope, honoring exact full-envelope token/byte ceilings
/// and advancing cursor over delivered or trailing examined keys; returns `BudgetTooSmall` if even
/// 1 item cannot fit on an empty page.
pub fn pack_paged_list<T, D, FC, FD>(
    candidates: Vec<(String, T)>,
    limit: usize,
    budget: EffectiveBudget,
    make_cursor: FC,
    make_data: FD,
) -> Result<String, DomainError>
where
    T: Clone + serde::Serialize,
    D: serde::Serialize,
    FC: Fn(&str) -> CursorPayload,
    FD: Fn(Vec<T>, Option<String>) -> D,
{
    pack_paged_list_with_tail(candidates, limit, None, budget, make_cursor, make_data)
}

/// Variant of `pack_paged_list` that accepts an optional `trailing_cursor_key` for windows where
/// unexamined candidates remain beyond `candidates` (including when all examined items were skipped).
pub fn pack_paged_list_with_tail<T, D, FC, FD>(
    mut candidates: Vec<(String, T)>,
    limit: usize,
    trailing_cursor_key: Option<String>,
    budget: EffectiveBudget,
    make_cursor: FC,
    make_data: FD,
) -> Result<String, DomainError>
where
    T: Clone + serde::Serialize,
    D: serde::Serialize,
    FC: Fn(&str) -> CursorPayload,
    FD: Fn(Vec<T>, Option<String>) -> D,
{
    let more_beyond_limit = candidates.len() > limit;
    if candidates.len() > limit {
        candidates.truncate(limit);
    }
    if candidates.is_empty() {
        return encode_empty_paged_envelope(
            trailing_cursor_key.as_deref(),
            budget,
            make_cursor,
            make_data,
        );
    }

    let total = candidates.len();
    let take_max = byte_viable_take_max(&candidates, budget.bytes, &make_data)?;
    let build_page = |take: usize| -> Result<(String, EnvelopeMeasurement), DomainError> {
        let clipped_by_budget = take < total;
        let has_more = more_beyond_limit || clipped_by_budget || trailing_cursor_key.is_some();
        let next_cursor =
            if has_more {
                let cursor_key = if clipped_by_budget || more_beyond_limit {
                    candidates[take - 1].0.as_str()
                } else {
                    trailing_cursor_key
                        .as_deref()
                        .unwrap_or(candidates[take - 1].0.as_str())
                };
                Some(encode_cursor(&make_cursor(cursor_key)).map_err(|_| {
                    DomainError::new(ErrorCode::InternalError, "cursor encode failed")
                })?)
            } else {
                None
            };
        let items: Vec<T> = candidates[..take].iter().map(|(_, v)| v.clone()).collect();
        let env = EnvelopeOk {
            v: WIRE_VERSION,
            ok: true,
            data: make_data(items, next_cursor),
            truncated: has_more,
        };
        encode_envelope_with_lf(&env)
            .map_err(|_| DomainError::new(ErrorCode::InternalError, "list encode failed"))
    };
    // The full no-cursor final page can be smaller than any clipped page: try it first.
    let final_page = !more_beyond_limit && trailing_cursor_key.is_none();
    if final_page && take_max == total {
        let (encoded, meas) = build_page(total)?;
        if fits(meas, budget) {
            return Ok(encoded);
        }
    }
    // Every remaining prefix carries a cursor; binary-search the exact maximal fitting one.
    let clipped_hi = take_max.min(total - usize::from(final_page));
    let best = largest_fitting_prefix(clipped_hi, |take| {
        let (_, meas) = build_page(take)?;
        Ok(fits(meas, budget))
    })?;
    if best >= 1 {
        return Ok(build_page(best)?.0);
    }
    let (_, meas) = build_page(1)?;
    Err(budget_too_small(meas, "next item exceeds requested budget"))
}

/// Precomputes each item's serialized byte length once and returns the largest prefix length
/// whose lower-bound envelope bytes can fit `budget_bytes`. The bound charges the empty
/// `truncated:true` envelope without a cursor plus cumulative item bytes and `k-1` separators;
/// real cursors and `truncated:false` only add bytes, so this never over-charges. Exact
/// full-envelope checks downstream verify the real serialized page.
fn byte_viable_take_max<T, D, FD>(
    candidates: &[(String, T)],
    budget_bytes: usize,
    make_data: &FD,
) -> Result<usize, DomainError>
where
    T: serde::Serialize,
    D: serde::Serialize,
    FD: Fn(Vec<T>, Option<String>) -> D,
{
    let empty_env = EnvelopeOk {
        v: WIRE_VERSION,
        ok: true,
        data: make_data(Vec::new(), None),
        truncated: true,
    };
    let (_, meas) = encode_envelope_with_lf(&empty_env)
        .map_err(|_| DomainError::new(ErrorCode::InternalError, "list encode failed"))?;
    let mut take_max = 0usize;
    let mut cum_bytes = meas.bytes;
    for (idx, (_, item)) in candidates.iter().enumerate() {
        let item_bytes = serde_json::to_string(item)
            .map_err(|_| DomainError::new(ErrorCode::InternalError, "list item encode failed"))?
            .len();
        let separator = usize::from(idx > 0);
        cum_bytes = cum_bytes
            .saturating_add(item_bytes)
            .saturating_add(separator);
        if cum_bytes > budget_bytes {
            break;
        }
        take_max = idx + 1;
    }
    Ok(take_max)
}

/// Binary-searches the largest prefix in `1..=hi` whose exact envelope fits, then scans upward
/// to absorb tiny cursor-length non-monotonicity so the returned prefix is the exact maximum.
fn largest_fitting_prefix(
    hi: usize,
    fits_page: impl Fn(usize) -> Result<bool, DomainError>,
) -> Result<usize, DomainError> {
    let (mut lo, mut top, mut best) = (1usize, hi, 0usize);
    while lo <= top {
        let mid = lo + (top - lo) / 2;
        if fits_page(mid)? {
            best = mid;
            lo = mid + 1;
        } else {
            top = mid - 1;
        }
    }
    if best == 0 && hi >= 1 && fits_page(1)? {
        best = 1;
    }
    while best < hi && fits_page(best + 1)? {
        best += 1;
    }
    Ok(best)
}

/// Builds a `BudgetTooSmall` error carrying retry hints clamped to wire budget floors.
fn budget_too_small(meas: EnvelopeMeasurement, message: &str) -> DomainError {
    DomainError::new(ErrorCode::BudgetTooSmall, message).with_details(ErrorDetails {
        needed_tokens: Some(meas.tokens.max(MIN_BUDGET_TOKENS)),
        needed_bytes: Some(meas.bytes.max(MIN_BUDGET_BYTES)),
        ..ErrorDetails::default()
    })
}

fn encode_empty_paged_envelope<T, D, FC, FD>(
    trailing_key: Option<&str>,
    budget: EffectiveBudget,
    make_cursor: FC,
    make_data: FD,
) -> Result<String, DomainError>
where
    D: serde::Serialize,
    FC: Fn(&str) -> CursorPayload,
    FD: Fn(Vec<T>, Option<String>) -> D,
{
    let next_cursor = trailing_key
        .map(|k| {
            encode_cursor(&make_cursor(k))
                .map_err(|_| DomainError::new(ErrorCode::InternalError, "cursor encode failed"))
        })
        .transpose()?;
    let env = EnvelopeOk {
        v: WIRE_VERSION,
        ok: true,
        data: make_data(Vec::new(), next_cursor.clone()),
        truncated: next_cursor.is_some(),
    };
    let (encoded, meas) = encode_envelope_with_lf(&env)
        .map_err(|_| DomainError::new(ErrorCode::InternalError, "list encode failed"))?;
    if !fits(meas, budget) {
        return Err(budget_too_small(meas, "empty response exceeds budget"));
    }
    Ok(encoded)
}
