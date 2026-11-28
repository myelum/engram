//! Core domain enums, error/exit codes, envelopes, and wire boundary validators.

use jiff::Timestamp;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::contract::secrets::detect_secret;

/// Wire major version supported by this binary.
pub const WIRE_VERSION: u8 = 1;
/// Default page limit when omitted.
pub const DEFAULT_LIST_LIMIT: usize = 20;
/// Default page limit for `outline` (covers typical modules in one call).
pub const DEFAULT_OUTLINE_LIMIT: usize = 64;
/// Default page limit for `handoff` listing.
pub const DEFAULT_HANDOFF_LIMIT: usize = 5;
/// Maximum page limit allowed on the wire.
pub const MAX_LIST_LIMIT: usize = 100;
/// Maximum changes per atomic commit.
pub const MAX_CHANGES_PER_COMMIT: usize = 256;
/// Maximum `supersedes` + `contradicts` links per memory revision.
pub const MAX_MEMORY_LINKS: usize = 4;

/// Wire and storage UTF-8 byte limits (`ARCHITECTURE.md:57` & v1.2 amendments).
pub mod limits {
    pub const LOGICAL_ID: usize = 64;
    pub const SHORT_LABEL: usize = 64;
    pub const SESSION_FIELD: usize = 128;
    pub const TITLE: usize = 160;
    pub const COMMIT_MESSAGE: usize = 512;
    pub const MEMORY_TEXT: usize = 4_096;
    pub const ACCEPTANCE: usize = 4_096;
    pub const HANDOFF_SUMMARY: usize = 4_096;
    pub const HANDOFF_VERIFICATION: usize = 2_048;
    pub const HANDOFF_NOTES: usize = 16_384;
    pub const HANDOFF_ITEM: usize = 512;
    pub const PATH: usize = 1_024;
    pub const SYMBOL_NAME: usize = 256;
    pub const SIGNATURE: usize = 512;
    pub const QUERY: usize = 512;
}

/// Stable domain error codes mapped to CLI exit codes (`ARCHITECTURE.md:73`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    InvalidInput,
    NotFound,
    PermissionDenied,
    UnsupportedVersion,
    BudgetTooSmall,
    PinsOverBudget,
    PinLimit,
    SecretBlocked,
    CapacityLimit,
    MigrationRequired,
    UnregisteredRoot,
    Conflict,
    CycleDetected,
    StaleCursor,
    AlreadyClaimed,
    LeaseLost,
    ClockSkew,
    InvalidTransition,
    IdempotencyMismatch,
    Busy,
    DeadlineExceeded,
    Corrupt,
    DiskFull,
    IoError,
    InternalError,
}

impl ErrorCode {
    /// Returns the stable CLI exit status (`2`, `3`, `4`, or `5`).
    #[must_use]
    pub const fn exit_code(self) -> u8 {
        match self {
            Self::InvalidInput
            | Self::NotFound
            | Self::PermissionDenied
            | Self::UnsupportedVersion
            | Self::BudgetTooSmall
            | Self::PinsOverBudget
            | Self::PinLimit
            | Self::SecretBlocked
            | Self::CapacityLimit
            | Self::MigrationRequired
            | Self::UnregisteredRoot => 2,
            Self::Conflict
            | Self::CycleDetected
            | Self::StaleCursor
            | Self::AlreadyClaimed
            | Self::LeaseLost
            | Self::ClockSkew
            | Self::InvalidTransition
            | Self::IdempotencyMismatch => 3,
            Self::Busy | Self::DeadlineExceeded => 4,
            Self::Corrupt | Self::DiskFull | Self::IoError | Self::InternalError => 5,
        }
    }

    /// Whether clients should automatically retry this error.
    #[must_use]
    pub const fn retryable(self) -> bool {
        matches!(self, Self::Busy | Self::DeadlineExceeded)
    }
}

/// Optional bounded machine-readable recovery hints attached to domain errors.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorDetails {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_head: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub needed_tokens: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub needed_bytes: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub holder: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<String>,
}

impl ErrorDetails {
    /// Returns true if no recovery fields are populated.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.current_head.is_none()
            && self.needed_tokens.is_none()
            && self.needed_bytes.is_none()
            && self.holder.is_none()
            && self.expires_at.is_none()
    }
}

/// Wire error body.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ErrorBody {
    pub code: ErrorCode,
    pub message: String,
    pub retryable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<ErrorDetails>,
}

/// Success wire envelope (field order fixed: `v`, `ok`, `data`, `truncated`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct EnvelopeOk<T: Serialize> {
    pub v: u8,
    pub ok: bool,
    pub data: T,
    pub truncated: bool,
}

/// Error wire envelope.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct EnvelopeErr {
    pub v: u8,
    pub ok: bool,
    pub error: ErrorBody,
}

/// Domain error carrying stable code, user-safe message, and optional bounded details.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{message}")]
pub struct DomainError {
    pub code: ErrorCode,
    pub message: String,
    pub details: Option<Box<ErrorDetails>>,
}

impl DomainError {
    /// Creates a domain error without extra details.
    #[must_use]
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            details: None,
        }
    }

    /// Attaches bounded recovery details when non-empty.
    #[must_use]
    pub fn with_details(mut self, details: ErrorDetails) -> Self {
        if !details.is_empty() {
            self.details = Some(Box::new(details));
        }
        self
    }

    /// Converts this error into its wire envelope representation.
    #[must_use]
    pub fn to_envelope(&self, include_details: bool) -> EnvelopeErr {
        EnvelopeErr {
            v: WIRE_VERSION,
            ok: false,
            error: ErrorBody {
                code: self.code,
                message: self.message.clone(),
                retryable: self.code.retryable(),
                details: if include_details {
                    self.details.as_deref().cloned()
                } else {
                    None
                },
            },
        }
    }
}

/// Memory entry categories with fixed decay half-lives (`ARCHITECTURE.md:137`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MemoryKind {
    Invariant,
    Decision,
    Blocker,
    Finding,
    File,
}

impl MemoryKind {
    /// Canonical lowercase wire string.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Invariant => "invariant",
            Self::Decision => "decision",
            Self::Blocker => "blocker",
            Self::Finding => "finding",
            Self::File => "file",
        }
    }

    /// Parses canonical lowercase string into `MemoryKind`.
    pub fn parse_str(s: &str) -> Result<Self, DomainError> {
        match s {
            "invariant" => Ok(Self::Invariant),
            "decision" => Ok(Self::Decision),
            "blocker" => Ok(Self::Blocker),
            "finding" => Ok(Self::Finding),
            "file" => Ok(Self::File),
            _ => Err(DomainError::new(
                ErrorCode::InvalidInput,
                "invalid memory kind",
            )),
        }
    }
}

/// Provenance verification status on a memory revision.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VerificationStatus {
    #[default]
    Unverified,
    Verified,
    Disputed,
}

impl VerificationStatus {
    /// Canonical lowercase wire string.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Unverified => "unverified",
            Self::Verified => "verified",
            Self::Disputed => "disputed",
        }
    }

    /// Parses canonical wire string.
    pub fn parse_str(s: &str) -> Result<Self, DomainError> {
        match s {
            "unverified" => Ok(Self::Unverified),
            "verified" => Ok(Self::Verified),
            "disputed" => Ok(Self::Disputed),
            _ => Err(DomainError::new(
                ErrorCode::InvalidInput,
                "invalid verificationStatus",
            )),
        }
    }
}

/// Active vs archived filter for `memory_search`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MemorySetStatus {
    #[default]
    Active,
    Archived,
}

/// Ticket type: epic or story.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TicketKind {
    Epic,
    Story,
}

impl TicketKind {
    /// Canonical wire string.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Epic => "epic",
            Self::Story => "story",
        }
    }

    /// Parses canonical wire string.
    pub fn parse_str(s: &str) -> Result<Self, DomainError> {
        match s {
            "epic" => Ok(Self::Epic),
            "story" => Ok(Self::Story),
            _ => Err(DomainError::new(
                ErrorCode::InvalidInput,
                "invalid ticket kind",
            )),
        }
    }
}

/// Story workflow state.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StoryStatus {
    Todo,
    Doing,
    Done,
}

impl StoryStatus {
    /// Canonical wire string.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Todo => "todo",
            Self::Doing => "doing",
            Self::Done => "done",
        }
    }

    /// Parses canonical wire string.
    pub fn parse_str(s: &str) -> Result<Self, DomainError> {
        match s {
            "todo" => Ok(Self::Todo),
            "doing" => Ok(Self::Doing),
            "done" => Ok(Self::Done),
            _ => Err(DomainError::new(
                ErrorCode::InvalidInput,
                "invalid story status",
            )),
        }
    }
}

/// Fixed lease mode determining TTL (`timer` = 90s, `event` = 600s).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LeaseMode {
    #[default]
    Timer,
    Event,
}

impl LeaseMode {
    /// Fixed server TTL in seconds.
    #[must_use]
    pub const fn ttl_seconds(self) -> i64 {
        match self {
            Self::Timer => 90,
            Self::Event => 600,
        }
    }

    /// Canonical wire string.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Timer => "timer",
            Self::Event => "event",
        }
    }

    /// Parses canonical wire string.
    pub fn parse_str(s: &str) -> Result<Self, DomainError> {
        match s {
            "timer" => Ok(Self::Timer),
            "event" => Ok(Self::Event),
            _ => Err(DomainError::new(
                ErrorCode::InvalidInput,
                "invalid leaseMode",
            )),
        }
    }
}

/// Claim liveness state computed at observation time.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClaimState {
    Active,
    Stale,
}

/// Inspect target category.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InspectKind {
    Memory,
    Ticket,
}

/// Optional view mode on `inspect`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InspectView {
    #[default]
    Default,
    Story,
}

/// Historical evidence pointer attached to a memory revision.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EvidenceRef {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub symbol: Option<String>,
    pub blob: String,
}

/// Validates a logical ID (1..=64 portable ASCII chars: `[A-Za-z0-9._:-]`) and screens secrets.
pub fn validate_logical_id(id: &str, field: &str) -> Result<(), DomainError> {
    if id.is_empty() || id.len() > limits::LOGICAL_ID {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            format!("{field} must be 1..={} ASCII bytes", limits::LOGICAL_ID),
        ));
    }
    if id == "." || id == ".." || id.contains("..") {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            format!("{field} contains invalid sequence"),
        ));
    }
    if !id
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b':'))
    {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            format!("{field} must contain only portable ASCII [A-Za-z0-9._:-]"),
        ));
    }
    if detect_secret(id).is_some() {
        return Err(DomainError::new(
            ErrorCode::SecretBlocked,
            format!("{field} rejected by secret screening"),
        ));
    }
    Ok(())
}

/// Validates a bounded UTF-8 string without NUL bytes and optionally runs secret screening.
pub fn validate_text(
    val: &str,
    field: &str,
    max_bytes: usize,
    allow_newlines: bool,
    screen_secrets: bool,
) -> Result<(), DomainError> {
    if val.trim().is_empty() || val.len() > max_bytes {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            format!("{field} must be non-empty and <= {max_bytes} UTF-8 bytes"),
        ));
    }
    for ch in val.chars() {
        if ch == '\0' {
            return Err(DomainError::new(
                ErrorCode::InvalidInput,
                format!("{field} contains NUL byte"),
            ));
        }
        if ch.is_control() && !(allow_newlines && matches!(ch, '\n' | '\r' | '\t')) {
            return Err(DomainError::new(
                ErrorCode::InvalidInput,
                format!("{field} contains forbidden control character"),
            ));
        }
    }
    if screen_secrets && detect_secret(val).is_some() {
        return Err(DomainError::new(
            ErrorCode::SecretBlocked,
            format!("{field} rejected by secret screening"),
        ));
    }
    Ok(())
}

/// Validates a 64-character lowercase SHA-256 hex digest.
pub fn validate_sha256_hex(val: &str, field: &str) -> Result<(), DomainError> {
    if val.len() != 64 || !val.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            format!("{field} must be 64 lowercase hex characters"),
        ));
    }
    Ok(())
}

/// Validates a tagged blob digest (`sha1:<40 hex>` or `sha256:<64 hex>`).
pub fn validate_tagged_blob(val: &str, field: &str) -> Result<(), DomainError> {
    if let Some(hex_part) = val.strip_prefix("sha1:") {
        if hex_part.len() == 40
            && hex_part
                .bytes()
                .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
        {
            return Ok(());
        }
    } else if let Some(hex_part) = val.strip_prefix("sha256:")
        && validate_sha256_hex(hex_part, field).is_ok()
    {
        return Ok(());
    }
    Err(DomainError::new(
        ErrorCode::InvalidInput,
        format!("{field} must be sha1:<40 hex> or sha256:<64 hex>"),
    ))
}

/// Validates a strict canonical lowercase hyphenated UUID (`8-4-4-4-12` hex).
pub fn validate_uuid(val: &str, field: &str) -> Result<String, DomainError> {
    let b = val.as_bytes();
    let hyphen_ok = b.len() == 36
        && b[8] == b'-'
        && b[13] == b'-'
        && b[18] == b'-'
        && b[23] == b'-'
        && b.iter().enumerate().all(|(idx, byte)| {
            matches!(idx, 8 | 13 | 18 | 23) || matches!(byte, b'0'..=b'9' | b'a'..=b'f')
        });
    if !hyphen_ok {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            format!("{field} must be a lowercase hyphenated UUID"),
        ));
    }
    let parsed = Uuid::parse_str(val).map_err(|_| {
        DomainError::new(
            ErrorCode::InvalidInput,
            format!("{field} must be a valid UUID"),
        )
    })?;
    Ok(parsed.hyphenated().to_string())
}

/// Validates a positive decimal integer string (`i64 >= 1`, no leading zeros).
pub fn parse_positive_decimal_id(val: &str, field: &str) -> Result<i64, DomainError> {
    if val.is_empty() || val.len() > 19 || !val.bytes().all(|b| b.is_ascii_digit()) {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            format!("{field} must be a positive decimal integer string"),
        ));
    }
    if val.len() > 1 && val.starts_with('0') {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            format!("{field} must not have leading zeros"),
        ));
    }
    let parsed: i64 = val
        .parse()
        .map_err(|_| DomainError::new(ErrorCode::InvalidInput, format!("{field} out of range")))?;
    if parsed < 1 {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            format!("{field} must be >= 1"),
        ));
    }
    Ok(parsed)
}

/// Validates a non-negative decimal integer string (`"0"` or positive integer).
pub fn parse_nonneg_decimal_id(val: &str, field: &str) -> Result<i64, DomainError> {
    if val == "0" {
        return Ok(0);
    }
    parse_positive_decimal_id(val, field)
}

/// Validates strict 20-byte RFC 3339 UTC timestamp (`YYYY-MM-DDTHH:MM:SSZ`) and returns UTC seconds.
pub fn parse_utc_timestamp(val: &str, field: &str) -> Result<i64, DomainError> {
    let b = val.as_bytes();
    if b.len() != 20
        || b[4] != b'-'
        || b[7] != b'-'
        || b[10] != b'T'
        || b[13] != b':'
        || b[16] != b':'
        || b[19] != b'Z'
    {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            format!("{field} must be RFC 3339 UTC YYYY-MM-DDTHH:MM:SSZ"),
        ));
    }
    let ts: Timestamp = val.parse().map_err(|_| {
        DomainError::new(
            ErrorCode::InvalidInput,
            format!("{field} is not a valid UTC time"),
        )
    })?;
    Ok(ts.as_second())
}

/// Formats UTC seconds as exact 20-byte RFC 3339 UTC (`YYYY-MM-DDTHH:MM:SSZ`).
#[must_use]
pub fn format_utc_timestamp(secs: i64) -> String {
    match Timestamp::from_second(secs) {
        Ok(ts) => ts.strftime("%Y-%m-%dT%H:%M:%SZ").to_string(),
        Err(_) => "1970-01-01T00:00:00Z".to_owned(),
    }
}

/// Validates a root-relative forward-slash path on the wire (`ARCHITECTURE.md:176`).
pub fn validate_relative_path(path: &str, field: &str) -> Result<(), DomainError> {
    if path.is_empty() || path.len() > limits::PATH {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            format!("{field} must be 1..={} UTF-8 bytes", limits::PATH),
        ));
    }
    if path.starts_with('/')
        || path.ends_with('/')
        || path.contains('\\')
        || path.contains('\0')
        || path.contains(':')
    {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            format!("{field} must be a clean root-relative '/' path"),
        ));
    }
    for comp in path.split('/') {
        if comp.is_empty() || comp == "." || comp == ".." {
            return Err(DomainError::new(
                ErrorCode::InvalidInput,
                format!("{field} contains invalid path component"),
            ));
        }
        if comp.chars().any(char::is_control) {
            return Err(DomainError::new(
                ErrorCode::InvalidInput,
                format!("{field} contains control character"),
            ));
        }
    }
    if detect_secret(path).is_some() {
        return Err(DomainError::new(
            ErrorCode::SecretBlocked,
            format!("{field} rejected by secret screening"),
        ));
    }
    Ok(())
}

/// Validates page `limit` (`1..=100`, default `20`).
pub fn validate_limit(limit: Option<usize>) -> Result<usize, DomainError> {
    validate_limit_with_default(limit, DEFAULT_LIST_LIMIT)
}

/// Validates page `limit` (`1..=100`) with a caller-specified default.
pub fn validate_limit_with_default(
    limit: Option<usize>,
    default_val: usize,
) -> Result<usize, DomainError> {
    let val = limit.unwrap_or(default_val);
    if val == 0 || val > MAX_LIST_LIMIT {
        return Err(DomainError::new(
            ErrorCode::InvalidInput,
            format!("limit must be in 1..={MAX_LIST_LIMIT}"),
        ));
    }
    Ok(val)
}
