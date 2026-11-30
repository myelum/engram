//! Application dispatch stubs for `settings` and `settings_set` (v1.6).

use crate::app::AppDispatcher;
use crate::contract::{DomainError, EffectiveBudget, ErrorCode, SettingsArgs, SettingsSetArgs};

impl AppDispatcher {
    /// Handles `settings` (stub until AW2a implements policy reads).
    pub(super) fn settings_op(
        &mut self,
        _args: SettingsArgs,
        _budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        Err(DomainError::new(
            ErrorCode::InvalidInput,
            "settings is not available in this build",
        ))
    }

    /// Handles `settings_set` (stub until AW2a implements operator policy writes).
    pub(super) fn settings_set_op(
        &mut self,
        _args: SettingsSetArgs,
        _budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        Err(DomainError::new(
            ErrorCode::InvalidInput,
            "settings_set is not available in this build",
        ))
    }
}
