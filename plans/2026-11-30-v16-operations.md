# engram 1.6 — operations (transition errors, lease explanations, local logs)

Status: ready (revision 2) · Repo: /mnt/Sabrent/homelab/engram · Branch: feat/v1.6 · Base:
feat/v1.6@fadcab2 · Started: 2026-11-30 · Tracker: plans/2026-11-30-v16-index.md

## Not in scope

Changing error codes, exit codes, messages, TTLs or heartbeat semantics. Logging arguments, query
text, memory text, paths other than the root, or any stored content. MCP logging (CLI-first). Remote
telemetry of any kind. Field-report items the owner has not confirmed.

## Goal

Owner-confirmed field items (2026-11-30): `invalid_transition` errors say the current state and what
is allowed (OP1, OP2); `lease_lost` says why the lease ended and how to re-claim (OP3); an opt-in
local command and hook log answers what ran, how big it was and why a hook was empty (OP4, OP5).
Adapter lease release at session end is in SF4–SF6. Common rules: index.

## Atoms

| Atom | Component | Role | Effort | After | Check | Status |
| --- | --- | --- | --- | --- | --- | --- |
| OP1 | transition details: contract + tickets (FT) | api-builder (gemini-4-neon via agy) | high | FR1 | worker gate | done 89275f2 |
| OP2 | transition details: claims, beats, memories (FT) | api-builder (gemini-4-neon via agy) | medium | OP1, OP3 | worker gate | done 54be10e |
| OP3 | lease_lost explanation + claim rules split (FL) | api-builder (gemini-4-neon via agy) | high | FR1, FD14 | worker gate | done e69aabb |
| OP4 | opt-in command log (FO) | api-builder (gemini-4-neon via agy) | high | FD14 | worker gate | done c7eafc1 |
| OP5 | opt-in hook log (FO) | api-builder (gemini-4-neon via agy) | medium | HF2 | adapter tests | done 65c1235 |

### OP1 — transition details: contract and tickets

- `ErrorDetails` (`src/contract/types.rs:116`) gains `currentState: Option<String>` (≤ 200 bytes) and
  `allowed: Option<Vec<String>>` (≤ 8 items, ≤ 64 bytes each; `Some(vec![])` = nothing allowed);
  `is_empty` accounts for them. Helper `DomainError::with_transition(current, allowed, hint)`.
- Code, message and exit code stay as today. Per site (`allowed` in this order):
  - `validate_story_status_edge` (`store/ticket_commit.rs:182`): `status=<old>`; todo → [todo,
    doing]; doing → [todo, doing, done]; done → [done, todo].
  - kind change (`ticket_commit.rs:48`): `kind=<old>`; [<old>]; hint `"create a new ticket instead"`.
  - doing without owner (`ticket_commit.rs:120`, `core/tickets.rs:123`, `validate_v11.rs:75`):
    `status=doing, owner=none`; [todo, "doing with owner"]; hint `"add --owner <name>"`.
  - done without acceptance (same three files, next check): `status=done, acceptance=none`; [doing,
    "done with acceptance"]; hint `"add --acceptance <text>"`.
  - unsatisfied prerequisites (`core/tickets.rs:68`): `blocked by <ids ≤ 5, comma-joined>`; [todo];
    hint `"finish the prerequisites first"`.
  - missing/archived epic (`tickets.rs:117`), edge to missing/non-story (`:175`), archive with edges
    (`:240`) or active stories (`:249`): `currentState` names the blocking fact (`epic <id> missing
    or archived`, `<n> edges remain`, `<n> active stories remain`); `allowed` empty.
- Files: types.rs, ticket_commit.rs, core/tickets.rs, validate_v11.rs.
- Red test `v16_invalid_transition_details_for_tickets` (status edge and doing-without-owner via
  `ticket set` or commit; code, message and exit unchanged).
- Emits: `details.currentState`, `details.allowed`, `details.hint` on `invalid_transition` only.
  Amend: "invalid_transition errors carry details.currentState and details.allowed."

### OP2 — transition details: claims, beats, memories

- `core/activity.rs:138` beatSeq: `beatSeq=<n>`; [<n> (replay), <n+1>].
- Claimability (moved by OP3 into `store/claim_rules.rs`): epic → `kind=epic`, []; done → `status=done`,
  [], hint `"reopen the story to todo first"`; blocked → `blocked by prerequisites`, [], hint `"engram
  ticket show <ID>"`.
- Archived memory put (`commit_memory.rs`, "memory is archived"): `archived`; [memory.restore].
- Files: core/activity.rs, claim_rules.rs, commit_memory.rs. Red test `v16_invalid_transition_details_for_claims`.
- Emits: as OP1.

### OP3 — lease_lost explanation and claim rules split

- First a verbatim move (activity_store.rs is 630 lines): `verify_story_claimable_at_head` (:475) and
  `revoke_ineligible_claims_tx` (:557–630) → `src/store/claim_rules.rs` (FD14 skeleton).
- `explain_lease_lost_tx(tx, epoch, story, claim_id, err) -> DomainError` in claim_rules.rs: returns
  `err` unchanged unless its code is `lease_lost`; else adds details:
  - head row exists, fence or run differs → `endedBy:"superseded"`, `holder` (existing field).
  - head row exists, expired → `endedBy:"expired"`, `endedAt` = row `expires_at` (RFC 3339).
  - no head row → newest `activity_events` row with this `claim_id`: `released`, `expired` or
    `revoked` with `endedAt` = its `at`; for `revoked`, `revokeReason` = `story_done` (story status
    done at head), `story_blocked` (in `blocked_stories` at head), else `operator`. None → `unknown`.
  - hint: `"take a new claim: engram claim --story <S> (new run, beatSeq restarts at 1)"`; for
    `story_done` hint `"story is done; reopen it before claiming"`.
- `ErrorDetails` gains `endedBy`, `endedAt`, `revokeReason` (skipped when `None`).
- Wiring (map_err to the helper): `activity_store.rs` :146, :200, :203, :430; `ledger_tx.rs:73`.
- Files: claim_rules.rs, activity_store.rs, types.rs. Wiring: ledger_tx.rs.
- Red test `v16_lease_lost_explains_expired_revoked_superseded` (expired beat, story set done then
  beat, `revoke` then beat, second claim then old beat). TTL and heartbeat behaviour unchanged.
- Emits: those details on `lease_lost` only. Amend: "lease_lost errors say how the lease ended
  (expired, released, revoked and why, superseded) and how to re-claim."

### OP4 — opt-in command log

- Switch: `ENGRAM_CMDLOG=on` (default off; `ENGRAM_LOG` is taken by tracing). Location:
  `<data_dir>/logs/commands.jsonl`, data dir from `resolve_data_dir` (`store/mod.rs:63`); dir 0700,
  file 0600. Rotation: before an append, a file ≥ 1 MiB is renamed to `commands.jsonl.1` (replacing
  it): at most 2 MiB on disk.
- `src/transport/cmdlog.rs`: `start(command: &'static str)` in `run` (`cli.rs`) after parsing (parse
  failures log `cli_parse`); `note_output(text)` from `write_stdout` (`cli_ops.rs:29`); `finish()`
  before `run` returns. One JSON line: `t` (RFC 3339 UTC), `v` (binary version), `op` (CLI command
  name, `request` stays `request`), `ok`, `code?`, `ms`, `bytes`, `truncated`, `results?` (length of
  the first array present among `data.hot|items|hits|symbols|memories|stories|claims|handoffs`),
  `root` (`--root` or cwd, canonical), `harness?` (`ENGRAM_HARNESS`), `session?` (`ENGRAM_SESSION`),
  `ids?` (boot only: `data.hot[].id`, ≤ 64). Never arguments or content.
- Failure rule: logging never changes stdout, stderr or the exit code; every error is ignored; no
  `unwrap`; one `write_all` of the line with `O_APPEND`.
- Files: cmdlog.rs, cli.rs, cli_ops.rs. Red tests `v16_cmdlog_off_by_default_and_fields` (no file when
  off; boot line has ids; no query text appears) and `v16_cmdlog_failure_keeps_result` (logs path is a
  file → identical stdout and exit).
- Emits: none. Amend: "ENGRAM_CMDLOG=on writes a local, rotated, content-free command log."

### OP5 — opt-in hook log

- New `adapters/lib/engram-log.sh`: `engram_log_hook <harness> <hook> <bytes> <empty_reason>
  <truncation> <ids>`; active only when `ENGRAM_CMDLOG=on`; appends one JSON line (built with `jq
  -nc`) to `<data_dir>/logs/hooks.jsonl` (same dir, modes and 1 MiB rotation as OP4): `t`, `harness`,
  `hook`, `session`, `subagent` (true when the payload has a non-empty `agent_id` or `agent_type`,
  false otherwise, null when the harness has no such field), `bytes`, `emptyReason`
  (`off|no_jq|no_binary|unregistered|timeout|error:<code>|no_data`), `truncation`
  (`none|boot_budget|block_cap|handoff_cut`), `ids` (rendered memory ids, ≤ 64). Every failure is
  ignored; the hook output is unchanged.
- Wire it into `lib/engram-context.sh` and `lib/engram-handoff-start.sh` (HF2). SF4–SF6 and AI2 call
  it from their own hooks.
- Files: lib/engram-log.sh, lib/engram-context.sh, lib/engram-handoff-start.sh. Test: new
  `adapters/test-hook-log.sh` (off → no file; on → one line per run with reason; read-only log dir →
  same hook output).
- Registration: owner sets `ENGRAM_CMDLOG=on` in harness env.
