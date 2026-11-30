//! Application dispatch stub for `impact` (v1.6).

use crate::app::AppDispatcher;
use crate::contract::{DomainError, EffectiveBudget, ErrorCode, ImpactArgs};

impl AppDispatcher {
    /// Handles `impact` (stub until RT8 implements test-command resolution).
    pub(super) fn impact_op(
        &mut self,
        _args: ImpactArgs,
        _budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        Err(DomainError::new(
            ErrorCode::InvalidInput,
            "impact is not available in this build",
        ))
    }
}
