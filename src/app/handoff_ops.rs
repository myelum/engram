//! Application dispatch for `handoff_resolve` and the `handoff save --auto` dirty probe (v1.6).

use crate::app::AppDispatcher;
use crate::contract::{DomainError, EffectiveBudget, HandoffResolveArgs};
use crate::source::dirty::DirtyState;

impl AppDispatcher {
    /// Handles `handoff_resolve`: closes one handoff by id, idempotent by value.
    pub(super) fn handoff_resolve_op(
        &mut self,
        args: HandoffResolveArgs,
        budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        let clock = self.clock.clone();
        let ledger = self.ledger_mut()?;
        ledger.handoff_resolve(&args, &|| clock.now_utc_secs(), budget)
    }

    /// Reads the bound worktree's dirty state for `handoff save --auto` (AW9b).
    pub fn dirty_state(&self) -> Result<DirtyState, DomainError> {
        self.source().dirty_state()
    }
}
