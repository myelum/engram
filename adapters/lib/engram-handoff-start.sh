#!/usr/bin/env bash
# Shared SessionStart whole-handoff hook for Claude Code (`docs/ARCHITECTURE.md` v1.6).
# Uses read-only boot only to discover `.data.latestHandoff.id`, then reads the full handoff
# by ID into its own `additionalContext` block (<= 9,600 bytes); prints `{}` on any failure
# and always exits 0. Opt out with ENGRAM_CONTEXT=off or ENGRAM_HANDOFF_START=off.
set -euo pipefail

readonly BOOT_TIMEOUT_SECS=3
readonly HANDOFF_TIMEOUT_SECS=3
# A boot or handoff read that ignores TERM is killed this much later.
readonly KILL_AFTER_SECS=0.5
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
engram_log_payload=""
log_harness="${ENGRAM_HARNESS:-claude-code}"
boot_env=""
boot_reason=""
handoff_env=""
handoff_reason=""

# Optional hook logger (OP5); missing logger must never alter hook output.
# shellcheck source-path=SCRIPTDIR source=engram-log.sh
source "$lib_dir/engram-log.sh" 2>/dev/null || true

log_hook_run() {
  declare -F engram_log_hook >/dev/null 2>&1 \
    && engram_log_hook "$log_harness" "SessionStart:handoff-start" "$1" "$2" "$3" "$4" || true
}

emit_empty() {
  log_hook_run 0 "${1:-error:unknown}" "none" ""
  printf '{}\n'
  exit 0
}

# step_limit and main_worktree_of.
# shellcheck source-path=SCRIPTDIR source=engram-git.sh
source "$lib_dir/engram-git.sh" 2>/dev/null || emit_empty "error:missing_helper"

# Runs command `$3...` in its own process group, sending TERM after `$1` seconds and escalating
# to KILL on the entire process group `$2` seconds later. Avoids uutils `timeout -k` leaving
# TERM-ignoring descendants alive when `sigaction(SIGKILL, SIG_IGN)` returns EINVAL.
run_timed() {
  local limit="$1" kill_after="$2"
  shift 2
  if ! command -v sleep >/dev/null 2>&1; then
    timeout -k "$kill_after" "$limit" "$@" 2>/dev/null </dev/null
    return $?
  fi
  local child_pid watcher_pid rc=0 wrc=0 prev_m=0
  [[ "$-" == *m* ]] && prev_m=1
  set -m
  "$@" 2>/dev/null </dev/null &
  child_pid=$!
  (
    set +m
    exec </dev/null >/dev/null 2>&1
    spid=""
    trap '[[ -z "$spid" ]] || kill "$spid" 2>/dev/null || true; exit 0' USR1
    sleep "$limit" &
    spid=$!
    wait "$spid" 2>/dev/null || true
    trap '[[ -z "$spid" ]] || kill "$spid" 2>/dev/null || true; exit 124' USR1
    kill -TERM -- "-$child_pid" "$child_pid" 2>/dev/null || true
    sleep "$kill_after" &
    spid=$!
    wait "$spid" 2>/dev/null || true
    kill -KILL -- "-$child_pid" "$child_pid" 2>/dev/null || true
    exit 137
  ) &
  watcher_pid=$!
  ((prev_m)) || set +m
  # shellcheck disable=SC2064
  trap "kill -KILL -- -$child_pid $child_pid -$watcher_pid $watcher_pid 2>/dev/null || true" INT TERM
  wait "$child_pid" 2>/dev/null || rc=$?
  kill -USR1 "$watcher_pid" 2>/dev/null || true
  wait "$watcher_pid" 2>/dev/null || wrc=$?
  kill -KILL -- "-$watcher_pid" 2>/dev/null || true
  trap - INT TERM
  if ((wrc == 124 || wrc == 137)); then
    kill -KILL -- "-$child_pid" "$child_pid" 2>/dev/null || true
    return "$wrc"
  fi
  return "$rc"
}

# Runs one read-only boot at `$1` (optional token budget `$2`); populates `boot_env`/`boot_reason`.
run_boot() {
  local limit args rc=0
  boot_env=""
  boot_reason=""
  if ! limit="$(step_limit "$BOOT_TIMEOUT_SECS")"; then boot_reason="timeout"; return 1; fi
  args=(--root "$1" --read-only boot)
  [[ -z "${2:-}" ]] || args+=(--budget "$2")
  [[ -z "$story" ]] || args+=(--story "$story")
  boot_env="$(run_timed "$limit" "$KILL_AFTER_SECS" "$engram_bin" "${args[@]}")" || rc=$?
  if ((rc == 124 || rc == 137)); then boot_env=""; boot_reason="timeout"; return 1; fi
  if [[ -z "$boot_env" ]]; then boot_reason="error:exit_${rc}"; return 1; fi
}

# Boots `$1`, retrying once with neededTokens + headroom when pins exceed the default budget.
boot_with_retry() {
  local root="$1" code needed
  run_boot "$root" || return 1
  code="$(jq -r 'if .ok == false then .error.code // "" else "" end' <<<"$boot_env" 2>/dev/null)" \
    || { boot_reason="error:invalid_json"; return 1; }
  if [[ "$code" == "pins_over_budget" || "$code" == "budget_too_small" ]]; then
    needed="$(jq -r '.error.details.neededTokens // 0' <<<"$boot_env" 2>/dev/null)" \
      || { boot_reason="error:$code"; return 1; }
    [[ "$needed" =~ ^[0-9]{1,9}$ ]] || { boot_reason="error:$code"; return 1; }
    needed=$((needed + 512))
    if ((needed > MAX_BUDGET_TOKENS)); then needed="$MAX_BUDGET_TOKENS"; fi
    run_boot "$root" "$needed" || return 1
  fi
}

# Reads one handoff by validated decimal ID `$2` from root `$1`, unbounded by the boot budget.
read_handoff() {
  local limit rc=0
  handoff_env=""
  handoff_reason=""
  if ! limit="$(step_limit "$HANDOFF_TIMEOUT_SECS")"; then handoff_reason="timeout"; return 1; fi
  handoff_env="$(run_timed "$limit" "$KILL_AFTER_SECS" "$engram_bin" --root "$1" \
    --read-only handoff --id "$2" --budget "$MAX_BUDGET_TOKENS" \
    --budget-bytes "$MAX_BUDGET_BYTES")" || rc=$?
  if ((rc == 124 || rc == 137)); then handoff_env=""; handoff_reason="timeout"; return 1; fi
  if [[ -z "$handoff_env" ]]; then handoff_reason="error:exit_${rc}"; return 1; fi
}

# Logs a non-empty rendered handoff block (only invoked when `ENGRAM_CMDLOG=on`).
log_rendered_handoff() {
  local meta bytes truncation
  meta="$(jq -r --arg id "$1" '
    (.hookSpecificOutput.additionalContext // "") as $ctx
    | (if ($ctx | endswith("\nfull text: engram handoff --id " + $id)) then "handoff_cut" else "none" end) as $trunc
    | [($ctx | utf8bytelength | tostring), $trunc] | join("\n")' <<<"$2" 2>/dev/null || true)"
  { IFS= read -r bytes || true; IFS= read -r truncation || true; } <<<"$meta"
  log_hook_run "${bytes:-0}" "" "${truncation:-none}" ""
}

classify_err() {
  declare -F engram_log_classify_error >/dev/null 2>&1 && engram_log_classify_error "$1" || printf 'error:unknown'
}

main() {
  local payload cwd root code pair id out harness=""
  while (($# > 0)); do
    case "$1" in
      --harness) (($# > 1)) || break; harness="$2"; shift 2 ;;
      *) shift ;;
    esac
  done
  log_harness="${harness:-${ENGRAM_HARNESS:-claude-code}}"
  payload="$(head -c "$MAX_STDIN_BYTES" || true)"
  engram_log_payload="$payload"
  [[ "${ENGRAM_CONTEXT:-}" != "off" && "${ENGRAM_HANDOFF_START:-}" != "off" ]] || emit_empty "off"
  command -v jq >/dev/null 2>&1 || emit_empty "no_jq"
  command -v timeout >/dev/null 2>&1 || emit_empty "no_binary"
  command -v "$engram_bin" >/dev/null 2>&1 || emit_empty "no_binary"

  cwd="$(jq -r '.cwd // "" | strings' <<<"$payload" 2>/dev/null)" || emit_empty "error:bad_stdin"
  [[ -n "$cwd" ]] || cwd="$PWD"
  [[ -d "$cwd" ]] || emit_empty "error:bad_cwd"
  [[ ! "${ENGRAM_STORY:-}" =~ ^[A-Za-z0-9._-]{1,64}$ ]] || story="$ENGRAM_STORY"

  root="$cwd"
  boot_with_retry "$root" || emit_empty "$boot_reason"
  code="$(jq -r '.error.code // ""' <<<"$boot_env" 2>/dev/null)" || emit_empty "error:invalid_json"
  if [[ "$code" == "unregistered_root" ]]; then
    command -v git >/dev/null 2>&1 || emit_empty "unregistered"
    pair="$(main_worktree_of "$cwd")" || { ((SECONDS >= deadline)) && emit_empty "timeout"; emit_empty "unregistered"; }
    root="${pair%%$'\n'*}"
    boot_with_retry "$root" || emit_empty "$boot_reason"
  fi

  jq -ce 'select(.ok == true and (.data | type) == "object")' <<<"$boot_env" >/dev/null 2>&1 \
    || emit_empty "$(classify_err "$boot_env")"
  if jq -ce '.data.latestHandoff == null' <<<"$boot_env" >/dev/null 2>&1; then emit_empty "no_data"; fi
  id="$(jq -r '.data.latestHandoff.id // "" | strings' <<<"$boot_env" 2>/dev/null)" || emit_empty "error:bad_handoff_id"
  [[ "$id" =~ ^[0-9]{1,20}$ ]] || emit_empty "error:bad_handoff_id"

  read_handoff "$root" "$id" || emit_empty "$handoff_reason"
  jq -ce 'select(.ok == true and (.data | type) == "object")' <<<"$handoff_env" >/dev/null 2>&1 \
    || emit_empty "$(classify_err "$handoff_env")"
  jq -ce 'select((.data.items | type) == "array" and (.data.items | length) > 0)' <<<"$handoff_env" >/dev/null 2>&1 \
    || emit_empty "no_data"
  out="$(jq -c --arg id "$id" --argjson max_bytes "$MAX_BLOCK_BYTES" \
    -f "$lib_dir/engram-handoff-start.jq" <<<"$handoff_env" 2>/dev/null)" || emit_empty "error:render"
  [[ "$out" != "{}" ]] || emit_empty "no_data"
  [[ "${ENGRAM_CMDLOG:-}" != "on" ]] || log_rendered_handoff "$id" "$out"
  printf '%s\n' "$out"
}

main "$@"
