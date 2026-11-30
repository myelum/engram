//! Application dispatch stub for `handoff_resolve` (v1.6).

use crate::app::AppDispatcher;
use crate::contract::{DomainError, EffectiveBudget, ErrorCode, HandoffResolveArgs};

impl AppDispatcher {
    /// Handles `handoff_resolve` (stub until AW8a implements handoff closing).
    pub(super) fn handoff_resolve_op(
        &mut self,
        _args: HandoffResolveArgs,
        _budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        Err(DomainError::new(
            ErrorCode::InvalidInput,
            "handoff_resolve is not available in this build",
        ))
    }
}
