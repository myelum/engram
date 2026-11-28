#!/usr/bin/env bash
# Opt-in Claude Code lifecycle hook adapter for Engram (`docs/ARCHITECTURE.md:119-129`).
# Strict no-op unless ENGRAM_STORY is set. Never injects model context, never guesses story IDs.
set -euo pipefail

# Drain stdin bounded to 64 KiB cleanly even on no-op exit.
RAW_PAYLOAD="$(head -c 65536 || true)"
if [ -z "${ENGRAM_STORY-}" ]; then
  printf '{}\n'
  exit 0
fi

ENGRAM_BIN="${ENGRAM_BIN:-engram}"
if ! command -v "$ENGRAM_BIN" >/dev/null 2>&1 || ! command -v jq >/dev/null 2>&1; then
  printf '{}\n'
  exit 0
fi

# Extract ONLY minimal lifecycle fields; drop prompts, tool inputs, and unrelated vendor fields.
EVENT_NAME="$(printf '%s' "$RAW_PAYLOAD" | jq -r '.hook_event_name // .event // ""' 2>/dev/null || true)"
SESSION_ID="$(printf '%s' "$RAW_PAYLOAD" | jq -r '.session_id // ""' 2>/dev/null || true)"
CWD_VAL="$(printf '%s' "$RAW_PAYLOAD" | jq -r '.cwd // ""' 2>/dev/null || true)"
MODEL_VAL="$(printf '%s' "$RAW_PAYLOAD" | jq -r '.model // ""' 2>/dev/null || true)"
TURN_VAL="$(printf '%s' "$RAW_PAYLOAD" | jq -r '.turn_id // ""' 2>/dev/null || true)"

STORY="$ENGRAM_STORY"
ROOT_DIR="${ENGRAM_ROOT:-${CWD_VAL:-$PWD}}"
SESSION_ID="${SESSION_ID:-${CLAUDE_SESSION_ID:-}}"
MODEL_VAL="${MODEL_VAL:-${ENGRAM_MODEL:-unknown}}"
[ -n "$MODEL_VAL" ] || MODEL_VAL="unknown"
[ -n "$SESSION_ID" ] || { printf '{}\n'; exit 0; }

STATE_ROOT="${ENGRAM_DATA_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/engram}/adapter-state"
(umask 077 && mkdir -p "$STATE_ROOT") 2>/dev/null || { printf '{}\n'; exit 0; }
if [ ! -d "$STATE_ROOT" ] || [ -L "$STATE_ROOT" ] || [ ! -O "$STATE_ROOT" ]; then
  printf '{}\n'
  exit 0
fi
chmod 0700 "$STATE_ROOT" 2>/dev/null || true

sha256_hex() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum | cut -c1-32
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 | cut -c1-32
  else
    openssl dgst -sha256 | awk '{print substr($NF, 1, 32)}'
  fi
}

STATE_KEY="$(printf 'claude:%s:%s' "$SESSION_ID" "$STORY" | sha256_hex)"
STATE_FILE="$STATE_ROOT/${STATE_KEY}.json"
LOCK_FILE="$STATE_ROOT/${STATE_KEY}.lock"

gen_uuid() {
  if [ -r /proc/sys/kernel/random/uuid ]; then
    cat /proc/sys/kernel/random/uuid
  else
    python3 -c 'import uuid; print(uuid.uuid4())'
  fi
}

deterministic_uuid() {
  local seed="$1"
  local hex
  hex="$(printf '%s' "$seed" | sha256_hex)"
  printf '%s-%s-4%s-8%s-%s' \
    "${hex:0:8}" "${hex:8:4}" "${hex:13:3}" "${hex:17:3}" "${hex:20:12}"
}

save_state() {
  local tmp="${STATE_FILE}.tmp.$$"
  umask 077
  printf '%s\n' "$1" > "$tmp"
  mv -f "$tmp" "$STATE_FILE"
}

run_engram_req() {
  local req_json="$1"
  printf '%s' "$req_json" | "$ENGRAM_BIN" --root "$ROOT_DIR" request 2>/dev/null || true
}

do_heartbeat() {
  local state="$1"
  local now="$2"
  local force="$3"
  local claim_id run_id last_at beat_seq pending_seq pending_model stored_root
  claim_id="$(printf '%s' "$state" | jq -r '.claimId // ""')"
  [ -n "$claim_id" ] || return 0
  stored_root="$(printf '%s' "$state" | jq -r '.root // ""')"
  [ -z "${ENGRAM_ROOT-}" ] && [ -n "$stored_root" ] && ROOT_DIR="$stored_root"
  run_id="$(printf '%s' "$state" | jq -r '.run')"
  last_at="$(printf '%s' "$state" | jq -r '.lastBeatAt // 0')"
  beat_seq="$(printf '%s' "$state" | jq -r '.beatSeq // 0')"
  pending_seq="$(printf '%s' "$state" | jq -r '.pendingBeatSeq // 0')"
  pending_model="$(printf '%s' "$state" | jq -r '.pendingBeatModel // ""')"

  local send_seq send_model
  if [ "$pending_seq" -gt 0 ]; then
    send_seq="$pending_seq"
    send_model="${pending_model:-$MODEL_VAL}"
  else
    if [ "$force" != "1" ] && [ $((now - last_at)) -lt 20 ]; then
      return 0
    fi
    send_seq=$((beat_seq + 1))
    send_model="$MODEL_VAL"
    state="$(printf '%s' "$state" | jq -c --argjson s "$send_seq" --arg m "$send_model" \
      '.pendingBeatSeq=$s | .pendingBeatModel=$m')"
    save_state "$state"
  fi

  local req resp ok err_code
  req="$(jq -cn --arg st "$STORY" --arg cid "$claim_id" --arg r "$run_id" \
    --argjson seq "$send_seq" --arg m "$send_model" \
    '{v:1,op:"heartbeat",args:{story:$st,claimId:$cid,run:$r,beatSeq:$seq,model:$m}}')"
  resp="$(run_engram_req "$req")"
  ok="$(printf '%s' "$resp" | jq -r '.ok // false' 2>/dev/null || echo false)"
  if [ "$ok" = "true" ]; then
    state="$(printf '%s' "$state" | jq -c --argjson seq "$send_seq" --argjson t "$now" --arg m "$send_model" \
      '.beatSeq=$seq | .lastBeatAt=$t | .model=$m | .pendingBeatSeq=0 | .pendingBeatModel=""')"
    save_state "$state"
  else
    err_code="$(printf '%s' "$resp" | jq -r '.error.code // ""' 2>/dev/null || true)"
    if [ "$err_code" = "lease_lost" ]; then
      state="$(printf '%s' "$state" | jq -c \
        '.claimId="" | .claimAttempt=((.claimAttempt // 0) + 1) | .beatSeq=0 | .pendingBeatSeq=0 | .pendingBeatModel=""')"
      save_state "$state"
    fi
  fi
}

release_fence() {
  local claim_id="$1"
  local run_id="$2"
  local req_id req resp ok retryable attempt
  req_id="$(deterministic_uuid "claude:release:${run_id}:${claim_id}")"
  req="$(jq -cn --arg st "$STORY" --arg cid "$claim_id" --arg r "$run_id" --arg rid "$req_id" \
    '{v:1,op:"release",args:{story:$st,claimId:$cid,run:$r,requestId:$rid}}')"
  for attempt in 1 2 3; do
    resp="$(run_engram_req "$req")"
    ok="$(printf '%s' "$resp" | jq -r '.ok // false' 2>/dev/null || echo false)"
    [ "$ok" = "true" ] && return 0
    retryable="$(printf '%s' "$resp" | jq -r '.error.retryable // false' 2>/dev/null || echo false)"
    [ "$retryable" = "true" ] || return 0
    [ "$attempt" -lt 3 ] && sleep 0.1
  done
}

handle_event() {
  local now state run_id claim_id claim_attempt stored_model stored_root turn_id req_id req resp new_cid
  now="$(date +%s)"
  if [ -f "$STATE_FILE" ]; then
    state="$(cat "$STATE_FILE")"
  else
    run_id="$(gen_uuid)"
    state="$(jq -cn --arg r "$run_id" --arg s "$SESSION_ID" --arg st "$STORY" \
      --arg root "$ROOT_DIR" --arg m "$MODEL_VAL" \
      '{run:$r,session:$s,story:$st,root:$root,model:$m,claimId:"",claimAttempt:0,beatSeq:0,lastBeatAt:0,pendingBeatSeq:0,pendingBeatModel:""}')"
  fi

  case "$EVENT_NAME" in
    SessionStart)
      state="$(printf '%s' "$state" | jq -c --arg root "$ROOT_DIR" --arg m "$MODEL_VAL" \
        '.root=$root | (if $m != "unknown" then .model=$m else . end)')"
      save_state "$state"
      ;;
    UserPromptSubmit)
      claim_id="$(printf '%s' "$state" | jq -r '.claimId // ""')"
      stored_model="$(printf '%s' "$state" | jq -r '.model // "unknown"')"
      [ "$MODEL_VAL" = "unknown" ] && MODEL_VAL="$stored_model"
      if [ -n "$claim_id" ]; then
        # Probe fence liveness on resume; if lease expired or was revoked, reacquire immediately below.
        do_heartbeat "$state" "$now" "1"
        [ -f "$STATE_FILE" ] && state="$(cat "$STATE_FILE")"
        claim_id="$(printf '%s' "$state" | jq -r '.claimId // ""')"
      fi
      if [ -z "$claim_id" ]; then
        run_id="$(printf '%s' "$state" | jq -r '.run')"
        claim_attempt="$(printf '%s' "$state" | jq -r '.claimAttempt // 0')"
        stored_root="$(printf '%s' "$state" | jq -r '.root // ""')"
        ROOT_DIR="${ENGRAM_ROOT:-${CWD_VAL:-${stored_root:-$PWD}}}"
        turn_id="${TURN_VAL:-prompt-${now}-${claim_attempt}}"
        req_id="$(deterministic_uuid "claude:claim:${run_id}:${SESSION_ID}:${STORY}:${turn_id}:${claim_attempt}")"
        req="$(jq -cn --arg st "$STORY" --arg rid "$req_id" --arg r "$run_id" \
          --arg t "$turn_id" --arg s "$SESSION_ID" --arg m "$MODEL_VAL" \
          '{v:1,op:"claim",args:{story:$st,requestId:$rid,run:$r,turn:$t,session:$s,harness:"claude",model:$m,leaseMode:"event"}}')"
        resp="$(run_engram_req "$req")"
        if [ "$(printf '%s' "$resp" | jq -r '.ok // false' 2>/dev/null || echo false)" = "true" ]; then
          new_cid="$(printf '%s' "$resp" | jq -r '.data.claimId')"
          state="$(printf '%s' "$state" | jq -c --arg cid "$new_cid" --argjson t "$now" \
            --arg m "$MODEL_VAL" --arg root "$ROOT_DIR" \
            '.claimId=$cid | .root=$root | .beatSeq=0 | .lastBeatAt=$t | .model=$m | .pendingBeatSeq=0 | .pendingBeatModel=""')"
          save_state "$state"
        fi
      fi
      ;;
    PreToolUse|PostToolUse|Stop|StopFailure)
      # Stop/StopFailure end a turn, NEVER release the claim (`ARCHITECTURE.md:123`).
      stored_model="$(printf '%s' "$state" | jq -r '.model // "unknown"')"
      [ "$MODEL_VAL" = "unknown" ] && MODEL_VAL="$stored_model"
      do_heartbeat "$state" "$now" "0"
      ;;
    SessionEnd)
      # Release ONLY the exact recorded fence for this (run, session, story); never release by story alone.
      claim_id="$(printf '%s' "$state" | jq -r '.claimId // ""')"
      run_id="$(printf '%s' "$state" | jq -r '.run // ""')"
      stored_root="$(printf '%s' "$state" | jq -r '.root // ""')"
      [ -z "${ENGRAM_ROOT-}" ] && [ -n "$stored_root" ] && ROOT_DIR="$stored_root"
      if [ -n "$claim_id" ] && [ -n "$run_id" ]; then
        release_fence "$claim_id" "$run_id"
      fi
      rm -f "$STATE_FILE"
      ;;
    *)
      ;;
  esac
}

# Serialize callbacks per (harness, session, story) fence via flock (or mkdir lock on macOS).
if command -v flock >/dev/null 2>&1; then
  (
    flock -w 4 9 || exit 0
    handle_event
  ) 9>"$LOCK_FILE"
else
  LOCK_DIR="${LOCK_FILE}.d"
  TRIES=0
  while ! mkdir "$LOCK_DIR" 2>/dev/null; do
    TRIES=$((TRIES + 1))
    if [ "$TRIES" -ge 40 ]; then
      printf '{}\n'
      exit 0
    fi
    sleep 0.1
  done
  trap 'rmdir "$LOCK_DIR" 2>/dev/null || true' EXIT
  handle_event
  rmdir "$LOCK_DIR" 2>/dev/null || true
  trap - EXIT
fi

printf '{}\n'
