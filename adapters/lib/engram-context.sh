#!/usr/bin/env bash
# Shared SessionStart context hook for Claude Code and Codex (`docs/ARCHITECTURE.md` v1.5).
# Prints a bounded, read-only engram boot packet as hook `additionalContext`; prints `{}` on
# any failure or empty ledger and always exits 0. Opt out with ENGRAM_CONTEXT=off.
set -euo pipefail

readonly BUDGET_TOKENS=1500
readonly MAX_RETRY_TOKENS=2500
readonly BOOT_TIMEOUT_SECS=5
readonly GIT_TIMEOUT_SECS=2
readonly TOTAL_DEADLINE_SECS=8
readonly MAX_BLOCK_BYTES=9600
readonly MAX_STDIN_BYTES=65536

lib_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
engram_bin="${ENGRAM_BIN:-engram}"
deadline=$((SECONDS + TOTAL_DEADLINE_SECS))

emit_empty() {
  printf '{}\n'
  exit 0
}

# Prints the smaller of step limit `$1` and the whole seconds left before the hook deadline;
# fails when no time is left, so the hook never runs past about TOTAL_DEADLINE_SECS.
step_limit() {
  local left=$((deadline - SECONDS))
  ((left > 0)) || return 1
  printf '%s' "$((left < $1 ? left : $1))"
}

# Runs one read-only boot at `$1` with token budget `$2`; prints the envelope (may be ok:false)
# or nothing once the deadline has passed.
run_boot() {
  local limit
  limit="$(step_limit "$BOOT_TIMEOUT_SECS")" || return 0
  timeout "$limit" "$engram_bin" --root "$1" --read-only boot --budget "$2" \
    2>/dev/null </dev/null || true
}

# Boots `$1`, retrying once with neededTokens (<= MAX_RETRY_TOKENS) when pins do not fit.
boot_with_retry() {
  local root="$1" env code needed
  env="$(run_boot "$root" "$BUDGET_TOKENS")"
  code="$(jq -r 'if .ok == false then .error.code // "" else "" end' <<<"$env" 2>/dev/null)" \
    || return 1
  if [[ "$code" == "pins_over_budget" || "$code" == "budget_too_small" ]]; then
    needed="$(jq -r '.error.details.neededTokens // 0' <<<"$env" 2>/dev/null)" || return 1
    [[ "$needed" =~ ^[0-9]{1,9}$ ]] || return 1
    if ((needed <= BUDGET_TOKENS)); then return 1; fi
    if ((needed > MAX_RETRY_TOKENS)); then needed="$MAX_RETRY_TOKENS"; fi
    env="$(run_boot "$root" "$needed")"
  fi
  printf '%s' "$env"
}

# Absolute git path query (`--git-dir`, `--git-common-dir`, `--show-toplevel`) for `$1`.
git_path() {
  local limit
  limit="$(step_limit "$GIT_TIMEOUT_SECS")" || return 1
  timeout "$limit" git -C "$1" rev-parse --path-format=absolute "$2" 2>/dev/null </dev/null
}

# Prints the main worktree of `$1` when `$1` is a linked worktree of the same repository.
main_worktree_of() {
  local dir="$1" git_dir common top main limit
  git_dir="$(git_path "$dir" --git-dir)" || return 1
  common="$(git_path "$dir" --git-common-dir)" || return 1
  top="$(git_path "$dir" --show-toplevel)" || return 1
  [[ -n "$common" && "$git_dir" != "$common" ]] || return 1
  limit="$(step_limit "$GIT_TIMEOUT_SECS")" || return 1
  main="$(timeout "$limit" git -C "$dir" worktree list --porcelain 2>/dev/null </dev/null \
    | sed -n '1s/^worktree //p')" || return 1
  [[ -n "$main" && -d "$main" && "$main" != "$top" ]] || return 1
  [[ "$(git_path "$main" --git-common-dir)" == "$common" ]] || return 1
  printf '%s\n%s\n' "$main" "$top"
}

main() {
  local payload cwd env code note="" pair main_root top
  payload="$(head -c "$MAX_STDIN_BYTES" || true)"
  [[ "${ENGRAM_CONTEXT:-}" != "off" ]] || emit_empty
  command -v jq >/dev/null 2>&1 || emit_empty
  command -v timeout >/dev/null 2>&1 || emit_empty
  command -v "$engram_bin" >/dev/null 2>&1 || emit_empty

  cwd="$(jq -r '.cwd // "" | strings' <<<"$payload" 2>/dev/null)" || emit_empty
  [[ -n "$cwd" ]] || cwd="$PWD"
  [[ -d "$cwd" ]] || emit_empty

  env="$(boot_with_retry "$cwd")" || emit_empty
  code="$(jq -r '.error.code // ""' <<<"$env" 2>/dev/null)" || emit_empty
  if [[ "$code" == "unregistered_root" ]] && command -v git >/dev/null 2>&1; then
    pair="$(main_worktree_of "$cwd")" || emit_empty
    main_root="${pair%%$'\n'*}"
    top="${pair#*$'\n'}"
    env="$(boot_with_retry "$main_root")" || emit_empty
    note="This worktree is not registered; run \`engram init --root $top\` before using recall/outline/remember here. Notes below come from the shared ledger of $main_root."
  fi

  jq -ce 'select(.ok == true and (.data | type) == "object")' <<<"$env" >/dev/null 2>&1 || emit_empty
  jq -c --arg note "$note" --argjson max_bytes "$MAX_BLOCK_BYTES" \
    -f "$lib_dir/engram-context.jq" <<<"$env" 2>/dev/null || emit_empty
}

main "$@"
