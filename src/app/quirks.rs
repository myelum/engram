//! Application dispatch stubs for `quirk_list`, `quirk_add`, and `quirk_remove` (v1.6).

use crate::app::AppDispatcher;
use crate::contract::{
    DomainError, EffectiveBudget, ErrorCode, QuirkAddArgs, QuirkListArgs, QuirkRemoveArgs,
};

impl AppDispatcher {
    /// Handles `quirk_list` (stub until RT10a implements machine quirks).
    pub(super) fn quirk_list_op(
        &mut self,
        _args: QuirkListArgs,
        _budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        Err(DomainError::new(
            ErrorCode::InvalidInput,
            "quirk_list is not available in this build",
        ))
    }

    /// Handles `quirk_add` (stub until RT10a implements machine quirks).
    pub(super) fn quirk_add_op(
        &mut self,
        _args: QuirkAddArgs,
        _budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        Err(DomainError::new(
            ErrorCode::InvalidInput,
            "quirk_add is not available in this build",
        ))
    }

    /// Handles `quirk_remove` (stub until RT10a implements machine quirks).
    pub(super) fn quirk_remove_op(
        &mut self,
        _args: QuirkRemoveArgs,
        _budget: EffectiveBudget,
    ) -> Result<String, DomainError> {
        Err(DomainError::new(
            ErrorCode::InvalidInput,
            "quirk_remove is not available in this build",
        ))
    }
}
