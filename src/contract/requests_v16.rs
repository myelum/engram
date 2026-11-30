//! Additive v1.6 wire request argument structs (shared home for new v1.6 operations).

use serde::Deserialize;

use crate::contract::fields::validate_uuid;
use crate::contract::types::DomainError;
use crate::contract::types_v16::{SettingKey, SettingValue, Settings};

/// Arguments for `settings_set` (operator-only project policy update).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SettingsSetArgs {
    pub request_id: String,
    pub key: SettingKey,
    pub value: String,
}

impl SettingsSetArgs {
    /// Canonicalizes `requestId` and validates `value` against `key` via [`Settings::parse_value`].
    pub fn validate(&mut self) -> Result<SettingValue, DomainError> {
        self.request_id = validate_uuid(&self.request_id, "requestId")?;
        Settings::parse_value(self.key, &self.value)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contract::types::ErrorCode;
    use crate::contract::types_v16::AgentWritesPolicy;

    #[test]
    fn settings_set_args_serde_and_validation() {
        let raw = r#"{"requestId":"550e8400-e29b-41d4-a716-446655440000","key":"agentWrites","value":"provisional"}"#;
        let mut args: SettingsSetArgs = serde_json::from_str(raw).unwrap();
        let val = args.validate().unwrap();
        assert_eq!(
            val,
            SettingValue::AgentWrites(AgentWritesPolicy::Provisional)
        );

        let bad_val = r#"{"requestId":"550e8400-e29b-41d4-a716-446655440000","key":"draftTtlDays","value":"0"}"#;
        let mut bad_args: SettingsSetArgs = serde_json::from_str(bad_val).unwrap();
        assert_eq!(
            bad_args.validate().unwrap_err().code,
            ErrorCode::InvalidInput
        );

        let unknown = r#"{"requestId":"550e8400-e29b-41d4-a716-446655440000","key":"pinPolicy","value":"owner","extra":1}"#;
        assert!(serde_json::from_str::<SettingsSetArgs>(unknown).is_err());
    }
}
