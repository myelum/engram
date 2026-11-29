//! Compact MCP tool definitions filtered strictly by launch capabilities (`ARCHITECTURE.md:61`).

use serde::Serialize;
use serde_json::{Value, json};

use crate::app::Capabilities;

/// MCP tool descriptor emitted by `tools/list`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolSpec {
    pub name: &'static str,
    pub description: &'static str,
    pub input_schema: Value,
}

/// Maps an MCP tool name (`engram_*`) to its canonical v1 operation name if enabled under `caps`.
#[must_use]
pub fn resolve_enabled_tool_op(tool_name: &str, caps: Capabilities) -> Option<&'static str> {
    let (op, needs_cache, needs_write) = match tool_name {
        "engram_boot" => ("boot", false, false),
        "engram_resume" => ("resume", false, false),
        "engram_brief" => ("brief", false, false),
        "engram_memory_search" => ("memory_search", false, false),
        "engram_decay" => ("decay", false, false),
        "engram_ready" => ("ready", false, false),
        "engram_recall" => ("recall", false, false),
        "engram_outline" => ("outline", false, false),
        "engram_history" => ("history", false, false),
        "engram_diff" => ("diff", false, false),
        "engram_claims" => ("claims", false, false),
        "engram_activity" => ("activity", false, false),
        "engram_inspect" => ("inspect", false, false),
        "engram_handoff" => ("handoff", false, false),
        "engram_index" => ("index", true, false),
        "engram_commit" => ("commit", false, true),
        "engram_rollback" => ("rollback", false, true),
        "engram_claim" => ("claim", false, true),
        "engram_heartbeat" => ("heartbeat", false, true),
        "engram_release" => ("release", false, true),
        "engram_handoff_save" => ("handoff_save", false, true),
        _ => return None,
    };
    if (needs_cache && !caps.allow_cache_refresh) || (needs_write && !caps.allow_write) {
        return None;
    }
    Some(op)
}

/// Builds the compact list of MCP tool descriptors enabled under `caps`.
#[must_use]
pub fn enabled_tool_specs(caps: Capabilities) -> Vec<McpToolSpec> {
    let mut tools = read_tool_specs();
    if caps.allow_cache_refresh {
        tools.push(tool(
            "engram_index",
            "Refresh derived worktree code index for one file, one page, or full sweep (all:true).",
            obj(
                json!({"path":{"type":"string"},"cursor":{"type":"string"},"all":{"type":"boolean"}}),
                &[],
            ),
        ));
    }
    if caps.allow_write {
        tools.extend(write_tool_specs());
    }
    tools
}

fn read_tool_specs() -> Vec<McpToolSpec> {
    let mut specs = ledger_read_tool_specs();
    specs.extend(source_and_activity_read_specs());
    specs
}

fn ledger_read_tool_specs() -> Vec<McpToolSpec> {
    vec![
        tool(
            "engram_boot",
            "Deterministic bounded boot packet (pins, focus, ready, hot memories).",
            obj(
                json!({"snapshot":{"type":"string"},"asOf":{"type":"string"},"story":{"type":"string"},"epic":{"type":"string"}}),
                &[],
            ),
        ),
        tool(
            "engram_resume",
            "Story-scoped resume packet with handoff baseline, dependency diff, and live worktree check drift.",
            obj(
                json!({"story":{"type":"string"},"snapshot":{"type":"string"},"asOf":{"type":"string"}}),
                &["story"],
            ),
        ),
        tool(
            "engram_brief",
            "Delegated subagent work brief derived from live story resume state, path-scoped rules, and expected evidence.",
            obj(
                json!({"story":{"type":"string"},"snapshot":{"type":"string"},"asOf":{"type":"string"},"markdown":{"type":"boolean"}}),
                &["story"],
            ),
        ),
        tool(
            "engram_memory_search",
            "Search ledger memory text at a snapshot.",
            obj(
                json!({"query":{"type":"string"},"snapshot":{"type":"string"},"kind":{"type":"string"},"story":{"type":"string"},"path":{"type":"string"},"status":{"type":"string"},"limit":{"type":"integer"},"cursor":{"type":"string"}}),
                &["query"],
            ),
        ),
        tool(
            "engram_decay",
            "Explain memory heat ranking at a snapshot and UTC time.",
            obj(
                json!({"snapshot":{"type":"string"},"asOf":{"type":"string"},"kind":{"type":"string"},"limit":{"type":"integer"},"cursor":{"type":"string"}}),
                &[],
            ),
        ),
        tool(
            "engram_ready",
            "List unblocked actionable todo stories.",
            obj(
                json!({"snapshot":{"type":"string"},"epic":{"type":"string"},"depth":{"type":"integer"},"limit":{"type":"integer"},"cursor":{"type":"string"}}),
                &[],
            ),
        ),
        tool(
            "engram_history",
            "List ledger snapshot ancestry newest-first.",
            obj(
                json!({"snapshot":{"type":"string"},"limit":{"type":"integer"},"cursor":{"type":"string"}}),
                &[],
            ),
        ),
        tool(
            "engram_diff",
            "Diff memories, tickets, and edges between two snapshots.",
            obj(
                json!({"from":{"type":"string"},"to":{"type":"string"},"limit":{"type":"integer"},"cursor":{"type":"string"}}),
                &["from", "to"],
            ),
        ),
    ]
}

fn source_and_activity_read_specs() -> Vec<McpToolSpec> {
    vec![
        tool(
            "engram_recall",
            "Search verified working-tree code declarations (and optional calls).",
            obj(
                json!({"query":{"type":"string"},"path":{"type":"string"},"includeCalls":{"type":"boolean"},"limit":{"type":"integer"},"cursor":{"type":"string"}}),
                &["query"],
            ),
        ),
        tool(
            "engram_outline",
            "Verified symbol outline for one source file in order.",
            obj(
                json!({"path":{"type":"string"},"includeCalls":{"type":"boolean"},"limit":{"type":"integer"},"cursor":{"type":"string"}}),
                &["path"],
            ),
        ),
        tool(
            "engram_claims",
            "List current-epoch story claims and live/stale expiry state.",
            obj(
                json!({"story":{"type":"string"},"state":{"type":"string"},"limit":{"type":"integer"},"cursor":{"type":"string"}}),
                &[],
            ),
        ),
        tool(
            "engram_activity",
            "Read ascending committed activity transitions after an event ID.",
            obj(
                json!({"afterEventId":{"type":"string"},"story":{"type":"string"},"limit":{"type":"integer"}}),
                &[],
            ),
        ),
        tool(
            "engram_inspect",
            "Inspect one memory or ticket revision (optional verifyEvidence or view:'story').",
            obj(
                json!({"snapshot":{"type":"string"},"kind":{"type":"string"},"id":{"type":"string"},"verifyEvidence":{"type":"boolean"},"view":{"type":"string"}}),
                &["kind", "id"],
            ),
        ),
        tool(
            "engram_handoff",
            "Read latest open or specific structured session handoffs for clean-session resume.",
            obj(
                json!({"id":{"type":"string"},"story":{"type":"string"},"includeResolved":{"type":"boolean"},"limit":{"type":"integer"},"cursor":{"type":"string"}}),
                &[],
            ),
        ),
    ]
}

fn write_tool_specs() -> Vec<McpToolSpec> {
    vec![
        tool(
            "engram_commit",
            "Atomic ledger commit (supports ticket.patch, optional dryRun, and releaseClaim).",
            obj(
                json!({"expectHead":{"type":"string"},"requestId":{"type":"string"},"message":{"type":"string"},"actor":{"type":"string"},"changes":{"type":"array"},"releaseClaim":{"type":"object"},"dryRun":{"type":"boolean"}}),
                &["expectHead", "message", "changes"],
            ),
        ),
        tool(
            "engram_rollback",
            "Append rollback snapshot restoring a prior snapshot state.",
            obj(
                json!({"expectHead":{"type":"string"},"requestId":{"type":"string"},"target":{"type":"string"},"actor":{"type":"string"}}),
                &["expectHead", "requestId", "target"],
            ),
        ),
        tool(
            "engram_claim",
            "Acquire an exclusive fenced lease on an eligible story.",
            obj(
                json!({"story":{"type":"string"},"requestId":{"type":"string"},"run":{"type":"string"},"turn":{"type":"string"},"session":{"type":"string"},"harness":{"type":"string"},"model":{"type":"string"},"leaseMode":{"type":"string"}}),
                &[
                    "story",
                    "requestId",
                    "run",
                    "turn",
                    "session",
                    "harness",
                    "model",
                ],
            ),
        ),
        tool(
            "engram_heartbeat",
            "Renew a live fenced claim monotonically by beatSeq.",
            obj(
                json!({"story":{"type":"string"},"claimId":{"type":"string"},"run":{"type":"string"},"beatSeq":{"type":"integer"},"model":{"type":"string"}}),
                &["story", "claimId", "run", "beatSeq"],
            ),
        ),
        tool(
            "engram_release",
            "Explicitly release an unexpired fenced claim.",
            obj(
                json!({"story":{"type":"string"},"claimId":{"type":"string"},"run":{"type":"string"},"requestId":{"type":"string"}}),
                &["story", "claimId", "run", "requestId"],
            ),
        ),
        tool(
            "engram_handoff_save",
            "Persist a bounded structured session handoff for clean-session resume.",
            obj(
                json!({"requestId":{"type":"string"},"story":{"type":"string"},"branch":{"type":"string"},"session":{"type":"string"},"harness":{"type":"string"},"model":{"type":"string"},"tokenCount":{"type":"integer"},"summary":{"type":"string"},"completed":{"type":"array"},"nextSteps":{"type":"array"},"touchedFiles":{"type":"array"},"openQuestions":{"type":"array"},"verification":{"type":"string"},"notes":{"type":"string"},"gitHead":{"type":"string"},"trackedFiles":{"type":"array"},"checks":{"type":"array"},"supersedesId":{"type":"string"}}),
                &["requestId", "summary"],
            ),
        ),
    ]
}

fn tool(name: &'static str, description: &'static str, args_schema: Value) -> McpToolSpec {
    McpToolSpec {
        name,
        description,
        input_schema: json!({
            "type": "object",
            "additionalProperties": false,
            "properties": {
                "args": args_schema,
                "budget": {
                    "type": "object",
                    "additionalProperties": false,
                    "properties": {
                        "tokens": {"type": "integer"},
                        "bytes": {"type": "integer"}
                    }
                }
            }
        }),
    }
}

fn obj(properties: Value, required: &[&str]) -> Value {
    if required.is_empty() {
        json!({"type": "object", "additionalProperties": false, "properties": properties})
    } else {
        json!({"type": "object", "additionalProperties": false, "properties": properties, "required": required})
    }
}
