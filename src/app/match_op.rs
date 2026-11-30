//! Application dispatch stub for `match` (v1.6).

use crate::app::AppDispatcher;
use crate::contract::{DomainError, EffectiveBudget, ErrorCode, MatchArgs};

impl AppDispatcher {
    /// Handles `match` (stub until RT4a implements per-path memory matching).
    pub(super) fn match_op(
        &mut self,
        _args: MatchArgs,
        _budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        Err(DomainError::new(
            ErrorCode::InvalidInput,
            "match is not available in this build",
        ))
    }
}
