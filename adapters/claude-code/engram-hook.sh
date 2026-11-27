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

STATE_ROOT="${XDG_RUNTIME_DIR:-${TMPDIR:-/tmp}}/engram-adapters-$(id -u)"
(umask 077 && mkdir -p "$STATE_ROOT") 2>/dev/null || true
chmod 0700 "$STATE_ROOT" 2>/dev/null || true

STATE_KEY="$(printf 'claude:%s:%s' "$SESSION_ID" "$STORY" | sha256sum | cut -c1-32)"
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
  hex="$(printf '%s' "$seed" | sha256sum | cut -c1-32)"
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
  local claim_id run_id last_at beat_seq pending_seq pending_model
  claim_id="$(printf '%s' "$state" | jq -r '.claimId // ""')"
  [ -n "$claim_id" ] || return 0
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
      state="$(printf '%s' "$state" | jq -c '.claimId="" | .beatSeq=0 | .pendingBeatSeq=0 | .pendingBeatModel=""')"
      save_state "$state"
    fi
  fi
}

# Serialize callbacks per (harness, session, story) fence via flock.
(
  flock -w 4 9 || exit 0
  NOW="$(date +%s)"
  if [ -f "$STATE_FILE" ]; then
    STATE="$(cat "$STATE_FILE")"
  else
    RUN_ID="$(gen_uuid)"
    STATE="$(jq -cn --arg r "$RUN_ID" --arg s "$SESSION_ID" --arg st "$STORY" \
      --arg root "$ROOT_DIR" --arg m "$MODEL_VAL" \
      '{run:$r,session:$s,story:$st,root:$root,model:$m,claimId:"",beatSeq:0,lastBeatAt:0,pendingBeatSeq:0,pendingBeatModel:""}')"
  fi

  case "$EVENT_NAME" in
    SessionStart)
      STATE="$(printf '%s' "$STATE" | jq -c --arg root "$ROOT_DIR" --arg m "$MODEL_VAL" \
        '.root=$root | (if $m != "unknown" then .model=$m else . end)')"
      save_state "$STATE"
      ;;
    UserPromptSubmit)
      CLAIM_ID="$(printf '%s' "$STATE" | jq -r '.claimId // ""')"
      RUN_ID="$(printf '%s' "$STATE" | jq -r '.run')"
      STORED_MODEL="$(printf '%s' "$STATE" | jq -r '.model // "unknown"')"
      [ "$MODEL_VAL" = "unknown" ] && MODEL_VAL="$STORED_MODEL"
      if [ -z "$CLAIM_ID" ]; then
        TURN_ID="${TURN_VAL:-prompt-$NOW}"
        REQ_ID="$(deterministic_uuid "claude:claim:${RUN_ID}:${SESSION_ID}:${STORY}:${TURN_ID}")"
        REQ="$(jq -cn --arg st "$STORY" --arg rid "$REQ_ID" --arg r "$RUN_ID" \
          --arg t "$TURN_ID" --arg s "$SESSION_ID" --arg m "$MODEL_VAL" \
          '{v:1,op:"claim",args:{story:$st,requestId:$rid,run:$r,turn:$t,session:$s,harness:"claude",model:$m,leaseMode:"event"}}')"
        RESP="$(run_engram_req "$REQ")"
        if [ "$(printf '%s' "$RESP" | jq -r '.ok // false' 2>/dev/null || echo false)" = "true" ]; then
          NEW_CID="$(printf '%s' "$RESP" | jq -r '.data.claimId')"
          STATE="$(printf '%s' "$STATE" | jq -c --arg cid "$NEW_CID" --argjson t "$NOW" --arg m "$MODEL_VAL" \
            '.claimId=$cid | .beatSeq=0 | .lastBeatAt=$t | .model=$m | .pendingBeatSeq=0 | .pendingBeatModel=""')"
          save_state "$STATE"
        fi
      else
        do_heartbeat "$STATE" "$NOW" "0"
      fi
      ;;
    PreToolUse|PostToolUse|Stop|StopFailure)
      # Stop/StopFailure end a turn, NEVER release the claim (`ARCHITECTURE.md:123`).
      STORED_MODEL="$(printf '%s' "$STATE" | jq -r '.model // "unknown"')"
      [ "$MODEL_VAL" = "unknown" ] && MODEL_VAL="$STORED_MODEL"
      do_heartbeat "$STATE" "$NOW" "0"
      ;;
    SessionEnd)
      # Release ONLY the exact recorded fence for this (run, session, story); never release by story alone.
      CLAIM_ID="$(printf '%s' "$STATE" | jq -r '.claimId // ""')"
      RUN_ID="$(printf '%s' "$STATE" | jq -r '.run // ""')"
      if [ -n "$CLAIM_ID" ] && [ -n "$RUN_ID" ]; then
        REQ_ID="$(deterministic_uuid "claude:release:${RUN_ID}:${CLAIM_ID}")"
        REQ="$(jq -cn --arg st "$STORY" --arg cid "$CLAIM_ID" --arg r "$RUN_ID" --arg rid "$REQ_ID" \
          '{v:1,op:"release",args:{story:$st,claimId:$cid,run:$r,requestId:$rid}}')"
        _="$(run_engram_req "$REQ")"
      fi
      rm -f "$STATE_FILE"
      ;;
    *)
      ;;
  esac
) 9>"$LOCK_FILE"

printf '{}\n'
