//! Compact wire response payloads with deterministic field ordering.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::contract::types::{
    ClaimState, EvidenceRef, LeaseMode, MemoryKind, StoryStatus, TicketKind, VerificationStatus,
};

/// One entry in `boot.data.hot`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BootHotItem {
    pub id: String,
    pub kind: MemoryKind,
    pub text: String,
    pub heat: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

/// Ready candidate included in `boot.data.ready`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BootReadyItem {
    pub id: String,
    pub title: String,
    pub epic: String,
    pub priority: u8,
}

/// Scoped target included in `boot.data.focus`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BootFocus {
    pub kind: TicketKind,
    pub id: String,
    pub title: String,
}

/// Rich pointer to the latest open session handoff included in `boot.data.latestHandoff`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BootHandoffHint {
    pub id: String,
    pub at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub story: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    pub summary: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub next_steps: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub verification: Option<String>,
}

/// Response payload for `boot` (field order fixed for pin prefix split).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootData {
    pub snapshot: String,
    pub as_of: String,
    pub hot: Vec<BootHotItem>,
    pub ready: Vec<BootReadyItem>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub focus: Option<BootFocus>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latest_handoff: Option<BootHandoffHint>,
}

/// Item in `memory_search` response.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemorySearchItem {
    pub id: String,
    pub rev: String,
    pub kind: MemoryKind,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub story: Option<String>,
    pub verification_status: VerificationStatus,
}

/// Response payload for `memory_search`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemorySearchData {
    pub snapshot: String,
    pub items: Vec<MemorySearchItem>,
    pub next_cursor: Option<String>,
}

/// Item in `decay` response.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecayItem {
    pub id: String,
    pub kind: MemoryKind,
    pub last_touch: String,
    pub heat: u16,
    pub pinned: bool,
}

/// Response payload for `decay`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecayData {
    pub snapshot: String,
    pub as_of: String,
    pub items: Vec<DecayItem>,
    pub next_cursor: Option<String>,
}

/// Neighbor summary inside `ready` or `inspect(view:"story")`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TicketNeighbor {
    pub id: String,
    pub status: StoryStatus,
    pub title: String,
}

/// Item in `ready` response.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ReadyItem {
    pub id: String,
    pub epic: String,
    pub title: String,
    pub priority: u8,
    pub owner: Option<String>,
    pub neighbors: Vec<TicketNeighbor>,
}

/// Response payload for `ready`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadyData {
    pub snapshot: String,
    pub items: Vec<ReadyItem>,
    pub next_cursor: Option<String>,
}

/// Structured skip breakdown for L2 `index`/`recall`/`outline`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedCounts {
    #[serde(skip_serializing_if = "is_zero")]
    pub secret: u32,
    #[serde(skip_serializing_if = "is_zero")]
    pub too_large: u32,
    #[serde(skip_serializing_if = "is_zero")]
    pub parse_error: u32,
    #[serde(skip_serializing_if = "is_zero")]
    pub non_utf8: u32,
    #[serde(skip_serializing_if = "is_zero")]
    pub denied: u32,
    #[serde(skip_serializing_if = "is_zero")]
    pub busy: u32,
    #[serde(skip_serializing_if = "is_zero")]
    pub discovery_limit: u32,
    #[serde(skip_serializing_if = "is_zero")]
    pub needs_index: u32,
}

const fn is_zero(n: &u32) -> bool {
    *n == 0
}

impl SkippedCounts {
    /// Returns true if any skip counter is non-zero.
    #[must_use]
    pub const fn any(&self) -> bool {
        self.secret > 0
            || self.too_large > 0
            || self.parse_error > 0
            || self.non_utf8 > 0
            || self.denied > 0
            || self.busy > 0
            || self.discovery_limit > 0
            || self.needs_index > 0
    }
}

/// Coverage classification for L2 recall/outline.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Coverage {
    Verified,
    Indexed,
    Partial,
}

/// One verified symbol hit from `recall` or `outline`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SymbolHit {
    pub path: String,
    pub blob: String,
    pub kind: String,
    pub name: String,
    pub signature: String,
    pub first_line: u32,
    pub last_line: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enclosing_symbol: Option<String>,
}

/// Response payload for `recall` and `outline`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecallData {
    pub items: Vec<SymbolHit>,
    pub coverage: Coverage,
    pub skipped: SkippedCounts,
    pub next_cursor: Option<String>,
}

/// Response payload for `index`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexData {
    pub checked: u32,
    pub indexed: u32,
    pub skipped: SkippedCounts,
    pub next_cursor: Option<String>,
}

/// One ticket mutation entry reported inside `commit.data.applied`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TicketAppliedSummary {
    pub id: String,
    pub action: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<StoryStatus>,
}

/// Structured mutation summary emitted by both real `commit` and `commit --dry-run`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitAppliedSummary {
    #[serde(skip_serializing_if = "is_zero")]
    pub memories_put: u32,
    #[serde(skip_serializing_if = "is_zero")]
    pub memories_touched: u32,
    #[serde(skip_serializing_if = "is_zero")]
    pub memories_archived: u32,
    #[serde(skip_serializing_if = "is_zero")]
    pub memories_restored: u32,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tickets: Vec<TicketAppliedSummary>,
    #[serde(skip_serializing_if = "is_zero")]
    pub edges_added: u32,
    #[serde(skip_serializing_if = "is_zero")]
    pub edges_removed: u32,
    #[serde(skip_serializing_if = "is_zero")]
    pub claims_released: u32,
    #[serde(skip_serializing_if = "is_zero")]
    pub claims_revoked: u32,
    #[serde(skip_serializing_if = "is_zero")]
    pub handoffs_resolved: u32,
}

const fn is_false(b: &bool) -> bool {
    !*b
}

/// Response payload for `commit`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitData {
    pub snapshot: String,
    pub parent: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub released_event_id: Option<String>,
    #[serde(skip_serializing_if = "is_false")]
    pub dry_run: bool,
    pub applied: CommitAppliedSummary,
}

/// Response payload for `rollback`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RollbackData {
    pub snapshot: String,
    pub parent: String,
    pub restored_from: String,
}

/// Entry in `history` response.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryItem {
    pub snapshot: String,
    pub parent: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub restored_from: Option<String>,
    pub at: String,
    pub actor: String,
    pub message: String,
}

/// Response payload for `history`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryData {
    pub items: Vec<HistoryItem>,
    pub next_cursor: Option<String>,
}

/// Entry in `diff` response.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffItem {
    pub kind: String,
    pub id: String,
    pub before_rev: Option<String>,
    pub after_rev: Option<String>,
}

/// Response payload for `diff`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffData {
    pub items: Vec<DiffItem>,
    pub next_cursor: Option<String>,
}

/// Response payload for `claim`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaimData {
    pub story: String,
    pub claim_id: String,
    pub lease_mode: LeaseMode,
    pub expires_at: String,
}

/// Response payload for `heartbeat`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeartbeatData {
    pub claim_id: String,
    pub beat_seq: u64,
    pub expires_at: String,
}

/// Response payload for `release`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseData {
    pub event_id: String,
    pub state: String,
    pub expires_at: Option<String>,
}

/// Entry in `claims` response.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaimListItem {
    pub story: String,
    pub claim_id: String,
    pub session: String,
    pub harness: String,
    pub model: String,
    pub worktree: String,
    pub state: ClaimState,
    pub expires_at: String,
}

/// Response payload for `claims`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaimsData {
    pub observed_at: String,
    pub items: Vec<ClaimListItem>,
    pub next_cursor: Option<String>,
}

/// Entry in `activity` response (decimal-string IDs, internal request fields excluded).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityEventItem {
    pub event_id: String,
    pub kind: String,
    pub at: String,
    pub snapshot: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub story: Option<String>,
    pub epoch: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub claim_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turn: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub harness: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worktree: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_heartbeat_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub beat_count: Option<u64>,
}

/// Response payload for `activity`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityData {
    pub items: Vec<ActivityEventItem>,
    pub next_after: String,
    pub has_more: bool,
}

/// Live evidence check result on `inspect(verifyEvidence:true)`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EvidenceFreshness {
    Matching,
    Changed,
    Missing,
    Unknown,
}

/// Detailed inspected memory item.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectMemoryItem {
    pub id: String,
    pub rev: String,
    pub kind: MemoryKind,
    pub text: String,
    pub pinned: bool,
    pub archived: bool,
    pub last_touch: String,
    pub origin: String,
    pub verification_status: VerificationStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub story: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub evidence: Option<EvidenceRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub evidence_status: Option<EvidenceFreshness>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub supersedes: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub contradicts: Vec<String>,
}

/// Live claim overlay for `inspect(view:"story")` at HEAD.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoryLiveClaim {
    pub observed_at: String,
    pub claim: Option<ClaimListItem>,
}

/// Detailed inspected ticket item.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectTicketItem {
    pub id: String,
    pub rev: String,
    pub kind: TicketKind,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub epic: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<StoryStatus>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub priority: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub acceptance: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub blocked: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub requires: Option<Vec<TicketNeighbor>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dependents: Option<Vec<TicketNeighbor>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub linked_memories: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub live_claim: Option<StoryLiveClaim>,
}

/// Tagged inspect payload.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(untagged)]
pub enum InspectedItem {
    Memory(InspectMemoryItem),
    Ticket(InspectTicketItem),
}

/// Response payload for `inspect`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct InspectData {
    pub snapshot: String,
    pub item: InspectedItem,
}

/// Response payload for `handoff_save`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HandoffSaveData {
    pub handoff_id: String,
    pub snapshot: String,
    pub epoch: String,
    pub created_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub superseded_id: Option<String>,
}

/// One structured session handoff record returned by `handoff`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HandoffItem {
    pub handoff_id: String,
    pub created_at: String,
    pub snapshot: String,
    pub snapshot_drifted: bool,
    pub epoch: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub story: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub harness: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token_count: Option<u64>,
    pub summary: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub completed: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub next_steps: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub touched_files: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub open_questions: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub verification: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub supersedes_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolved_at: Option<String>,
}

/// Response payload for `handoff`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HandoffData {
    pub head: String,
    pub epoch: String,
    pub items: Vec<HandoffItem>,
    pub next_cursor: Option<String>,
}

/// Operator `status` response payload.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusData {
    pub project_id: String,
    pub root_id: String,
    pub head: String,
    pub head_seq: i64,
    pub snapshots: u64,
    pub active_memories: u64,
    pub archived_memories: u64,
    pub tickets: u64,
    pub edges: u64,
    pub active_claims: u64,
    pub open_handoffs: u64,
    pub registered_roots: u64,
    pub ledger_bytes: u64,
    pub ledger_wal_bytes: u64,
    pub cache_bytes: u64,
    pub cache_wal_bytes: u64,
    pub roots: BTreeMap<String, String>,
}
