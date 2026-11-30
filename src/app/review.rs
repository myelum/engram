//! Application dispatch stub for `review` (v1.6).

use crate::app::AppDispatcher;
use crate::contract::{DomainError, EffectiveBudget, ErrorCode, ReviewArgs};

impl AppDispatcher {
    /// Handles `review` (stub until AW7 implements triage queries).
    pub(super) fn review_op(
        &mut self,
        _args: ReviewArgs,
        _budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        Err(DomainError::new(
            ErrorCode::InvalidInput,
            "review is not available in this build",
        ))
    }
}
