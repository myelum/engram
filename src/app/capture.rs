//! Application dispatch stub for `capture` (v1.6).

use crate::app::AppDispatcher;
use crate::contract::{CaptureArgs, DomainError, EffectiveBudget, ErrorCode};

impl AppDispatcher {
    /// Handles `capture` (stub until RT9a implements commit/test draft capture).
    pub(super) fn capture_op(
        &mut self,
        _args: CaptureArgs,
        _budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        Err(DomainError::new(
            ErrorCode::InvalidInput,
            "capture is not available in this build",
        ))
    }
}
