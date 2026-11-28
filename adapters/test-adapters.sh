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
printf '{"hook_event_name":"StopFailure","session_id":"claude-s1","cwd":"%s"}\n' "$REPO" | "$SCRIPT_DIR/claude-code/engram-hook.sh" >/dev/null

STILL_HELD="$("$ENGRAM_BIN" --root "$REPO" claims --story S1 | jq -r '.data.items[0].claimId')"
[ "$STILL_HELD" = "$FENCE_1" ] || { echo "FAIL: Stop/StopFailure must NOT release claim!" >&2; exit 1; }

# Unrelated SessionEnd (never claimed) MUST NOT release claude-s1's fence!
printf '{"hook_event_name":"SessionEnd","session_id":"other-sess","cwd":"%s"}\n' "$REPO" | "$SCRIPT_DIR/claude-code/engram-hook.sh" >/dev/null
STILL_HELD2="$("$ENGRAM_BIN" --root "$REPO" claims --story S1 | jq -r '.data.items[0].claimId')"
[ "$STILL_HELD2" = "$FENCE_1" ] || { echo "FAIL: unrelated SessionEnd released another session's fence!" >&2; exit 1; }

# Owning SessionEnd WITHOUT cwd and from an unrelated PWD must still release using stored root!
(cd "$TMP_DIR" && printf '{"hook_event_name":"SessionEnd","session_id":"claude-s1"}\n' | "$SCRIPT_DIR/claude-code/engram-hook.sh" >/dev/null)
AFTER_CL="$("$ENGRAM_BIN" --root "$REPO" claims --story S1 | jq '.data.items | length')"
[ "$AFTER_CL" = "0" ] || { echo "FAIL: owning SessionEnd without cwd leaked claim!" >&2; exit 1; }

# 3b. Claude Code UserPromptSubmit after external revoke (lease_lost) reacquires immediately!
printf '{"hook_event_name":"SessionStart","session_id":"claude-s2","cwd":"%s","model":"opus-5.5"}\n' "$REPO" | "$SCRIPT_DIR/claude-code/engram-hook.sh" >/dev/null
printf '{"hook_event_name":"UserPromptSubmit","session_id":"claude-s2","cwd":"%s","turn_id":"t1"}\n' "$REPO" | "$SCRIPT_DIR/claude-code/engram-hook.sh" >/dev/null
FENCE_2="$("$ENGRAM_BIN" --root "$REPO" claims --story S1 | jq -r '.data.items[0].claimId')"
"$ENGRAM_BIN" --root "$REPO" revoke --story S1 --expect-claim "$FENCE_2" --confirm >/dev/null
printf '{"hook_event_name":"UserPromptSubmit","session_id":"claude-s2","cwd":"%s","turn_id":"t2"}\n' "$REPO" | "$SCRIPT_DIR/claude-code/engram-hook.sh" >/dev/null
FENCE_3="$("$ENGRAM_BIN" --root "$REPO" claims --story S1 | jq -r '.data.items[0].claimId // ""')"
[ -n "$FENCE_3" ] && [ "$FENCE_3" != "$FENCE_2" ] || { echo "FAIL: UserPromptSubmit did not reacquire after lease_lost!" >&2; exit 1; }
printf '{"hook_event_name":"SessionEnd","session_id":"claude-s2","cwd":"%s"}\n' "$REPO" | "$SCRIPT_DIR/claude-code/engram-hook.sh" >/dev/null

# 4. Verify full Codex lifecycle: SessionStart -> UserPromptSubmit -> Interrupt (keeps claim!) -> SessionEnd without cwd (releases!).
printf '{"hook_event_name":"SessionStart","session_id":"codex-s1","cwd":"%s","model":"gpt-6.2-sol"}\n' "$REPO" | "$SCRIPT_DIR/codex/engram-hook.sh"
printf '{"hook_event_name":"UserPromptSubmit","session_id":"codex-s1","cwd":"%s","turn_id":"ct1"}\n' "$REPO" | "$SCRIPT_DIR/codex/engram-hook.sh"
CLAIMED_CODEX="$("$ENGRAM_BIN" --root "$REPO" claims --story S1 | jq -r '.data.items[0].harness')"
[ "$CLAIMED_CODEX" = "codex" ] || { echo "FAIL: expected codex claim, got $CLAIMED_CODEX" >&2; exit 1; }

printf '{"hook_event_name":"Interrupt","session_id":"codex-s1","cwd":"%s"}\n' "$REPO" | "$SCRIPT_DIR/codex/engram-hook.sh"
STILL_CODEX="$("$ENGRAM_BIN" --root "$REPO" claims --story S1 | jq '.data.items | length')"
[ "$STILL_CODEX" = "1" ] || { echo "FAIL: Interrupt must NOT release Codex claim!" >&2; exit 1; }

(cd "$TMP_DIR" && printf '{"hook_event_name":"SessionEnd","session_id":"codex-s1"}\n' | "$SCRIPT_DIR/codex/engram-hook.sh")
AFTER_CODEX="$("$ENGRAM_BIN" --root "$REPO" claims --story S1 | jq '.data.items | length')"
[ "$AFTER_CODEX" = "0" ] || { echo "FAIL: Codex SessionEnd without cwd leaked claim!" >&2; exit 1; }

# 4b. Verify Pi extension lifecycle, shutdown-vs-inflight-claim race, and abrupt process.exit cleanup!
if command -v bun >/dev/null 2>&1; then
  PI_HARNESS="$TMP_DIR/test-pi-lease.ts"
  cat <<'EOF' > "$PI_HARNESS"
type Handler = (...args: unknown[]) => unknown;

function makeMockPi() {
	const handlers = new Map<string, Handler[]>();
	return {
		on(event: string, fn: Handler) {
			const list = handlers.get(event) ?? [];
			list.push(fn);
			handlers.set(event, list);
		},
		async emit(event: string, payload: unknown = {}, ctx: unknown = {}) {
			for (const fn of handlers.get(event) ?? []) {
				await fn(payload, ctx);
			}
		},
		emitSync(event: string, payload: unknown = {}, ctx: unknown = {}) {
			for (const fn of handlers.get(event) ?? []) {
				fn(payload, ctx);
			}
		},
	};
}

const mode = process.argv[2];
const repo = process.argv[3];
const modPath = process.argv[4];
const { default: piLease } = await import(modPath);
const pi = makeMockPi();
piLease(pi as never);

const ctx = {
	cwd: repo,
	model: { id: "qwen4-max" },
	sessionManager: { getSessionId: () => `pi-test-${mode}` },
};

if (mode === "lifecycle") {
	await pi.emit("session_start", {}, ctx);
	await pi.emit("agent_start", {}, ctx);
	await pi.emit("turn_end", {}, ctx);
	await pi.emit("session_shutdown", {}, ctx);
} else if (mode === "inflight-race") {
	await pi.emit("session_start", {}, ctx);
	const claiming = pi.emit("agent_start", {}, ctx);
	pi.emitSync("session_shutdown", {}, ctx);
	await claiming;
} else if (mode === "abrupt-exit") {
	await pi.emit("session_start", {}, ctx);
	await pi.emit("agent_start", {}, ctx);
	process.exit(0);
}
EOF
  PI_MOD="$SCRIPT_DIR/pi/engram-lease.ts"
  ENGRAM_ROOT="$REPO" bun run "$PI_HARNESS" lifecycle "$REPO" "$PI_MOD"
  AFTER_PI_1="$("$ENGRAM_BIN" --root "$REPO" claims --story S1 | jq '.data.items | length')"
  [ "$AFTER_PI_1" = "0" ] || { echo "FAIL: Pi lifecycle left leaked claim!" >&2; exit 1; }

  ENGRAM_ROOT="$REPO" bun run "$PI_HARNESS" inflight-race "$REPO" "$PI_MOD"
  AFTER_PI_2="$("$ENGRAM_BIN" --root "$REPO" claims --story S1 | jq '.data.items | length')"
  [ "$AFTER_PI_2" = "0" ] || { echo "FAIL: Pi inflight claim + shutdown race leaked claim!" >&2; exit 1; }

  ENGRAM_ROOT="$REPO" bun run "$PI_HARNESS" abrupt-exit "$REPO" "$PI_MOD"
  AFTER_PI_3="$("$ENGRAM_BIN" --root "$REPO" claims --story S1 | jq '.data.items | length')"
  [ "$AFTER_PI_3" = "0" ] || { echo "FAIL: Pi abrupt exit without session_shutdown leaked claim!" >&2; exit 1; }

  PI_CLAIMS="$("$ENGRAM_BIN" --root "$REPO" status | jq '.data.health.claims.claimed')"
  [ "$PI_CLAIMS" -ge 7 ] || { echo "FAIL: expected >=7 total claims across Claude/Codex/Pi, got $PI_CLAIMS" >&2; exit 1; }
fi

EXPIRED_CNT="$("$ENGRAM_BIN" --root "$REPO" status | jq '.data.health.claims.expired')"
[ "$EXPIRED_CNT" = "0" ] || { echo "FAIL: expected 0 expired claims across adapter suite, got $EXPIRED_CNT" >&2; exit 1; }

# 5. Deep ledger integrity check passes!
INTEGRITY="$("$ENGRAM_BIN" --root "$REPO" check | jq -r '.data.integrity')"
[ "$INTEGRITY" = "ok" ] || { echo "FAIL: ledger check failed!" >&2; exit 1; }

echo "PASS: all Claude Code, Codex, and Pi adapter lifecycle checks passed"
