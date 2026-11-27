#!/usr/bin/env bash
# End-to-end conformance test for Engram's Claude Code and Codex lifecycle hook adapters
# against a real `engram` binary on an isolated temp repo (`docs/ARCHITECTURE.md:119-129`).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ENGRAM_BIN="${ENGRAM_BIN:-engram}"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

export ENGRAM_DATA_DIR="$TMP_DIR/data"
REPO="$TMP_DIR/repo"
mkdir -p "$REPO"

# 1. Initialize repo and seed epic E1 + story S1.
HEAD="$("$ENGRAM_BIN" --root "$REPO" init | jq -r '.data.head')"
REQ_SEED='{"v":1,"op":"commit","args":{"expectHead":"'"$HEAD"'","requestId":"11111111-1111-4111-8111-111111111101","message":"seed","changes":[{"type":"ticket.put","id":"E1","kind":"epic","title":"Adapter Test"},{"type":"ticket.put","id":"S1","kind":"story","epic":"E1","title":"Verify hooks","status":"todo","priority":2}]}}'
printf '%s' "$REQ_SEED" | "$ENGRAM_BIN" --root "$REPO" request >/dev/null

# 2. Verify strict no-op when ENGRAM_STORY is unset.
unset ENGRAM_STORY || true
OUT="$(printf '{"hook_event_name":"UserPromptSubmit","session_id":"s0","cwd":"%s"}\n' "$REPO" | "$SCRIPT_DIR/claude-code/engram-hook.sh")"
[ "$OUT" = "{}" ] || { echo "FAIL: expected {} when ENGRAM_STORY unset, got: $OUT" >&2; exit 1; }
CL_CNT="$("$ENGRAM_BIN" --root "$REPO" claims | jq '.data.items | length')"
[ "$CL_CNT" = "0" ] || { echo "FAIL: unset ENGRAM_STORY created a claim!" >&2; exit 1; }

# 3. Verify full Claude Code lifecycle: SessionStart -> UserPromptSubmit -> PreToolUse -> Stop (keeps claim!) -> SessionEnd (releases!).
export ENGRAM_STORY="S1"
export ENGRAM_BIN

printf '{"hook_event_name":"SessionStart","session_id":"claude-s1","cwd":"%s","model":"opus-5.5"}\n' "$REPO" | "$SCRIPT_DIR/claude-code/engram-hook.sh" >/dev/null
printf '{"hook_event_name":"UserPromptSubmit","session_id":"claude-s1","cwd":"%s","turn_id":"t1"}\n' "$REPO" | "$SCRIPT_DIR/claude-code/engram-hook.sh" >/dev/null

CLAIMED_BY="$("$ENGRAM_BIN" --root "$REPO" claims --story S1 | jq -r '.data.items[0].harness')"
FENCE_1="$("$ENGRAM_BIN" --root "$REPO" claims --story S1 | jq -r '.data.items[0].claimId')"
[ "$CLAIMED_BY" = "claude" ] || { echo "FAIL: expected claude claim, got $CLAIMED_BY" >&2; exit 1; }

printf '{"hook_event_name":"PreToolUse","session_id":"claude-s1","cwd":"%s"}\n' "$REPO" | "$SCRIPT_DIR/claude-code/engram-hook.sh" >/dev/null
printf '{"hook_event_name":"Stop","session_id":"claude-s1","cwd":"%s"}\n' "$REPO" | "$SCRIPT_DIR/claude-code/engram-hook.sh" >/dev/null

STILL_HELD="$("$ENGRAM_BIN" --root "$REPO" claims --story S1 | jq -r '.data.items[0].claimId')"
[ "$STILL_HELD" = "$FENCE_1" ] || { echo "FAIL: Stop must NOT release claim!" >&2; exit 1; }

# Unrelated SessionEnd (never claimed) MUST NOT release claude-s1's fence!
printf '{"hook_event_name":"SessionEnd","session_id":"other-sess","cwd":"%s"}\n' "$REPO" | "$SCRIPT_DIR/claude-code/engram-hook.sh" >/dev/null
STILL_HELD2="$("$ENGRAM_BIN" --root "$REPO" claims --story S1 | jq -r '.data.items[0].claimId')"
[ "$STILL_HELD2" = "$FENCE_1" ] || { echo "FAIL: unrelated SessionEnd released another session's fence!" >&2; exit 1; }

# Owning SessionEnd releases cleanly!
printf '{"hook_event_name":"SessionEnd","session_id":"claude-s1","cwd":"%s"}\n' "$REPO" | "$SCRIPT_DIR/claude-code/engram-hook.sh" >/dev/null
AFTER_CL="$("$ENGRAM_BIN" --root "$REPO" claims --story S1 | jq '.data.items | length')"
[ "$AFTER_CL" = "0" ] || { echo "FAIL: owning SessionEnd did not release claim!" >&2; exit 1; }

# 4. Verify full Codex lifecycle: SessionStart -> UserPromptSubmit -> Interrupt (keeps claim!) -> SessionEnd (releases!).
printf '{"hook_event_name":"SessionStart","session_id":"codex-s1","cwd":"%s","model":"gpt-6.2-sol"}\n' "$REPO" | "$SCRIPT_DIR/codex/engram-hook.sh"
printf '{"hook_event_name":"UserPromptSubmit","session_id":"codex-s1","cwd":"%s","turn_id":"ct1"}\n' "$REPO" | "$SCRIPT_DIR/codex/engram-hook.sh"
CLAIMED_CODEX="$("$ENGRAM_BIN" --root "$REPO" claims --story S1 | jq -r '.data.items[0].harness')"
[ "$CLAIMED_CODEX" = "codex" ] || { echo "FAIL: expected codex claim, got $CLAIMED_CODEX" >&2; exit 1; }

printf '{"hook_event_name":"Interrupt","session_id":"codex-s1","cwd":"%s"}\n' "$REPO" | "$SCRIPT_DIR/codex/engram-hook.sh"
STILL_CODEX="$("$ENGRAM_BIN" --root "$REPO" claims --story S1 | jq '.data.items | length')"
[ "$STILL_CODEX" = "1" ] || { echo "FAIL: Interrupt must NOT release Codex claim!" >&2; exit 1; }

printf '{"hook_event_name":"SessionEnd","session_id":"codex-s1","cwd":"%s"}\n' "$REPO" | "$SCRIPT_DIR/codex/engram-hook.sh"
AFTER_CODEX="$("$ENGRAM_BIN" --root "$REPO" claims --story S1 | jq '.data.items | length')"
[ "$AFTER_CODEX" = "0" ] || { echo "FAIL: Codex SessionEnd did not release claim!" >&2; exit 1; }

# 5. Deep ledger integrity check passes!
INTEGRITY="$("$ENGRAM_BIN" --root "$REPO" check | jq -r '.data.integrity')"
[ "$INTEGRITY" = "ok" ] || { echo "FAIL: ledger check failed!" >&2; exit 1; }

echo "PASS: all Claude Code and Codex adapter lifecycle checks passed"
