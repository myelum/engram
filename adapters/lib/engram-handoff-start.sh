#!/usr/bin/env bash
# Shared SessionStart whole-handoff hook for Claude Code (`docs/ARCHITECTURE.md` v1.6).
# Uses read-only boot only to discover `.data.latestHandoff.id`, then reads the full handoff
# by ID into its own `additionalContext` block (<= 9,600 bytes); prints `{}` on any failure
# and always exits 0. Opt out with ENGRAM_CONTEXT=off or ENGRAM_HANDOFF_START=off.
set -euo pipefail

readonly BOOT_TIMEOUT_SECS=3
readonly HANDOFF_TIMEOUT_SECS=3
readonly GIT_TIMEOUT_SECS=2
readonly TOTAL_DEADLINE_SECS=8
readonly MAX_BLOCK_BYTES=9600
readonly MAX_STDIN_BYTES=65536
readonly MAX_BUDGET_TOKENS=32768
readonly MAX_BUDGET_BYTES=262144

lib_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
engram_bin="${ENGRAM_BIN:-engram}"
deadline=$((SECONDS + TOTAL_DEADLINE_SECS))
story=""

emit_empty() {
  printf '{}\n'
  exit 0
}

# step_limit and main_worktree_of.
# shellcheck source-path=SCRIPTDIR source=engram-git.sh
source "$lib_dir/engram-git.sh" 2>/dev/null || emit_empty

# Runs one read-only boot at `$1` (optional token budget `$2`); prints the envelope or nothing.
run_boot() {
  local limit args
  limit="$(step_limit "$BOOT_TIMEOUT_SECS")" || return 0
  args=(--root "$1" --read-only boot)
  [[ -z "${2:-}" ]] || args+=(--budget "$2")
  [[ -z "$story" ]] || args+=(--story "$story")
  timeout "$limit" "$engram_bin" "${args[@]}" 2>/dev/null </dev/null || true
}

# Boots `$1`, retrying once with neededTokens + headroom when pins exceed the default budget.
boot_with_retry() {
  local root="$1" env code needed
  env="$(run_boot "$root")"
  code="$(jq -r 'if .ok == false then .error.code // "" else "" end' <<<"$env" 2>/dev/null)" \
    || return 1
  if [[ "$code" == "pins_over_budget" || "$code" == "budget_too_small" ]]; then
    needed="$(jq -r '.error.details.neededTokens // 0' <<<"$env" 2>/dev/null)" || return 1
    [[ "$needed" =~ ^[0-9]{1,9}$ ]] || return 1
    needed=$((needed + 512))
    if ((needed > MAX_BUDGET_TOKENS)); then needed="$MAX_BUDGET_TOKENS"; fi
    env="$(run_boot "$root" "$needed")"
  fi
  printf '%s' "$env"
}

# Reads one handoff by validated decimal ID `$2` from root `$1`, unbounded by the boot budget.
read_handoff() {
  local limit
  limit="$(step_limit "$HANDOFF_TIMEOUT_SECS")" || return 0
  timeout "$limit" "$engram_bin" --root "$1" --read-only handoff --id "$2" \
    --budget "$MAX_BUDGET_TOKENS" --budget-bytes "$MAX_BUDGET_BYTES" \
    2>/dev/null </dev/null || true
}

main() {
  local payload cwd root env code pair id handoff_env
  payload="$(head -c "$MAX_STDIN_BYTES" || true)"
  [[ "${ENGRAM_CONTEXT:-}" != "off" ]] || emit_empty
  [[ "${ENGRAM_HANDOFF_START:-}" != "off" ]] || emit_empty
  command -v jq >/dev/null 2>&1 || emit_empty
  command -v timeout >/dev/null 2>&1 || emit_empty
  command -v "$engram_bin" >/dev/null 2>&1 || emit_empty

  cwd="$(jq -r '.cwd // "" | strings' <<<"$payload" 2>/dev/null)" || emit_empty
  [[ -n "$cwd" ]] || cwd="$PWD"
  [[ -d "$cwd" ]] || emit_empty

  if [[ "${ENGRAM_STORY:-}" =~ ^[A-Za-z0-9._-]{1,64}$ ]]; then
    story="$ENGRAM_STORY"
  fi

  root="$cwd"
  env="$(boot_with_retry "$root")" || emit_empty
  code="$(jq -r '.error.code // ""' <<<"$env" 2>/dev/null)" || emit_empty
  if [[ "$code" == "unregistered_root" ]] && command -v git >/dev/null 2>&1; then
    pair="$(main_worktree_of "$cwd")" || emit_empty
    root="${pair%%$'\n'*}"
    env="$(boot_with_retry "$root")" || emit_empty
  fi

  jq -ce 'select(.ok == true and (.data | type) == "object")' <<<"$env" >/dev/null 2>&1 || emit_empty
  id="$(jq -r '.data.latestHandoff.id // "" | strings' <<<"$env" 2>/dev/null)" || emit_empty
  [[ "$id" =~ ^[0-9]{1,20}$ ]] || emit_empty

  handoff_env="$(read_handoff "$root" "$id")"
  jq -ce 'select(.ok == true and (.data.items | type) == "array" and (.data.items | length) > 0)' \
    <<<"$handoff_env" >/dev/null 2>&1 || emit_empty
  jq -c --arg id "$id" --argjson max_bytes "$MAX_BLOCK_BYTES" \
    -f "$lib_dir/engram-handoff-start.jq" <<<"$handoff_env" 2>/dev/null || emit_empty
}

main "$@"
