//! Wire contract facade: request decoding, validation, canonical JSON, budgets, and cursors.

pub mod budget;
pub mod cursor;
pub mod json;
pub mod requests;
pub mod responses;
pub mod secrets;
pub mod types;
pub mod validate;

pub use budget::{
    EffectiveBudget, EnvelopeMeasurement, check_pin_admission, count_tokens,
    encode_envelope_with_lf, fits, resolve_budget,
};
pub use cursor::{CursorPayload, decode_cursor, encode_cursor};
pub use json::{
    CanonicalValue, MAX_INPUT_BYTES, MAX_JSON_DEPTH, StrictJsonError, canonical_obj,
    canonical_to_serde_value, parse_strict_json, to_canonical_json,
};
pub use requests::*;
pub use responses::*;
pub use secrets::{SecretMatch, detect_secret};
pub use types::*;
pub use validate::{decode_and_validate_request, decode_mcp_tool_call, validate_request};

/// Serializes an error envelope guaranteed to fit within a budget ceiling,
/// dropping optional `details` if needed to respect the budget.
#[must_use]
pub fn format_error_envelope(err: &DomainError, budget: Option<EffectiveBudget>) -> String {
    let with_details = err.to_envelope(true);
    if let Ok((encoded, meas)) = encode_envelope_with_lf(&with_details)
        && budget.is_none_or(|b| fits(meas, b))
    {
        return encoded;
    }
    let bare = err.to_envelope(false);
    match encode_envelope_with_lf(&bare) {
        Ok((encoded, _)) => encoded,
        Err(_) => "{\"v\":1,\"ok\":false,\"error\":{\"code\":\"internal_error\",\"message\":\"Serialization failed.\",\"retryable\":false}}\n".to_owned(),
    }
}

/// Fixed short error envelope for malformed or sub-minimum budgets (`< 128` tokens or `< 512` bytes).
#[must_use]
pub fn fixed_budget_floor_error() -> String {
    "{\"v\":1,\"ok\":false,\"error\":{\"code\":\"budget_too_small\",\"message\":\"Minimum budget is 128 tokens and 512 bytes.\",\"retryable\":false}}\n".to_owned()
}
