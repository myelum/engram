//! Application dispatch for `impact` (v1.6).

use crate::app::AppDispatcher;
use crate::contract::{DomainError, EffectiveBudget, ImpactArgs};

impl AppDispatcher {
    /// Handles `impact`: fixed-template test commands for changed paths (never executed).
    pub(super) fn impact_op(
        &mut self,
        args: ImpactArgs,
        budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        self.source.impact(&args, budget)
    }
}
