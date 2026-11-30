# engram 1.6 — safe agent writes (W1–W7, B1, F6, F8, F9, H5)

Status: draft · Repo: /mnt/Sabrent/homelab/engram · Branch: feat/v1.6 · Base: 381c29f · Started:
2026-11-30 · Tracker: plans/2026-11-30-v16-index.md

## Not in scope

Any write from a read path (boot, recall, match and brief stay side-effect free). Automatic promotion.
New MCP tools. Schema changes (all columns come from FD8).

## Goal

Agents can write freely but safely: opt-in drafts with expiry, session caps, dedup, owner-only pins,
explicit outcomes that steer heat, owner review, and handoffs that never shadow richer ones.
Defaults keep 1.5 behaviour (D5). Common rules: index. Slices marked "6 files" have ≤ 10-line edits
in at least two of them; the 250-line stop rule still applies.

## Atoms

| Atom | Component | Role | Effort | After | Check | Status |
| --- | --- | --- | --- | --- | --- | --- |
| AW1 | boot row fields, structured evidence, scoped omission (F6, F8, H5) | api-builder (gemini-4-neon via agy) | high | FD9 | gate G | todo |
| AW2 | settings + operator channel (W3 base) | api-builder (gemini-4-neon via agy) | xhigh | FD6, FD8 | gate G | todo |
| AW3 | owner pin policy + memory.pin (W3) | api-builder (gemini-4-neon via agy) | xhigh | AW2 | gate G | todo |
| AW4 | provisional drafts, session cap, boot filters (W1, W5) | api-builder (gemini-4-neon via agy) | xhigh | AW1, AW3 | gate G | todo |
| AW5 | dedup, supersede by id, similarIds, boot honours links (W4, B1) | api-builder (gemini-4-neon via agy) | high | AW4 | gate G | todo |
| AW6 | memory.outcome, memory.promote, outcome heat (B1, W2) | api-builder (gemini-4-neon via agy) | high | AW5 | gate G | todo |
| AW7 | review op + admin review/promote/reject (W2, W6) | api-builder (gemini-4-neon via agy) | high | AW6 | gate G | todo |
| AW8 | handoff resolve + supersede-latest (F9) | api-builder (gemini-4-neon via agy) | high | FD4, FD6, FD8 | gate G | todo |
| AW9 | handoff tier + `handoff save --auto` (W7, H7 core) | api-builder (gemini-4-neon via agy) | high | AW8 | gate G | todo |

### AW1 — boot row fields, structured evidence, scoped omission

- `BootHotItem` (`src/contract/responses.rs:21`) gains `title?`, `pinned` (serialised only when true),
  `origin?` (omitted when `"agent"`), `verificationStatus?` (omitted when `unverified`).
  `BootCandidate` (`src/store/ledger_boot.rs`) carries title, origin, verification, scope flag.
- Title display: when `title` is set and text starts with `title + "\n"`, emit text without that
  prefix (FTS still indexes the folded text). Same for `MemorySearchItem` (gains `title?`).
- Budget: if the pinned set fits the budget only in the 1.5 row shape, emit pinned rows in the 1.5
  shape (no new fields) so no ledger gets a new `pins_over_budget`. Test both paths.
- H5: every candidate with non-empty `scope_paths` is excluded from boot (`ledger_boot.rs:96`
  today keeps scoped unpinned rows). `BootData` gains `scopedOmitted: u32` (skipped when 0).
- F8 (`src/transport/cli_remember.rs`): `remember --title T` also sets `memory.put.title`. All
  `--evidence` pointers become structured: first → `evidence`, rest → `extraEvidence`; > 8 pointers →
  `invalid_input "at most 8 --evidence pointers"`. `PATH:S-E` sets `firstLine`/`lastLine` and keeps
  `symbol "L{S}-L{E}"`. No more `[evidence: …]` text suffix.
- `InspectMemoryItem` (`responses.rs:348`) gains `extraEvidence: [{path, symbol?, blob, firstLine?,
  lastLine?, status}]`, each checked by the existing verify closure (`src/store/ledger_inspect.rs`, 545).
- Files: responses.rs, ledger_boot.rs, core/boot_rank.rs, cli_remember.rs, ledger_inspect.rs.
- Red tests (tests/conformance_v16_writes.rs): `v16_boot_rows_expose_title_pinned_origin`,
  `v16_scoped_memories_never_in_boot`, `v16_remember_stores_all_evidence_structured`.
- Amend: "Boot rows may carry title, pinned, origin and verificationStatus. Scoped memories never
  appear in boot (`scopedOmitted`). remember stores up to 8 structured evidence pointers."

### AW2 — settings and operator channel

- New `src/store/settings_store.rs`: `load_settings_tx(&Connection) -> Settings` (missing keys →
  D5 defaults); `set_setting_tx(conn, key, value, now, request_id)` upserts and inserts an
  `activity_events` row `kind='policy'` at the current head snapshot with `request_id`.
- Ops (`OperationV1`; `SettingsSetArgs` already in `src/contract/requests_v16.rs` from FD7): `settings` (read, no args) →
  `{settings:{agentWrites,pinPolicy,sessionWriteCap,bootAgentRows,draftTtlDays,machineQuirks}}`;
  `settings_set {requestId, key, value}` (write). Same requestId + same args replays the receipt.
- `Capabilities` (`src/app/mod.rs`) gains `operator: bool` (false in `full()`/`read_only()`; new
  `operator()`). `settings_set` without operator → `permission_denied`, hint `"run engram admin policy
  set <key> <value> in a terminal"`.
- New `src/transport/cli_admin_ops.rs`: `AdminCommand` (clap `Subcommand`, flattened hidden into
  `Command`), `admin policy show|set KEY VALUE`, and `confirm_operator(project_id) -> Result<()>`:
  needs `stdin` and `stderr` `IsTerminal`, prints `Type the first 8 characters of project <id> to
  confirm:` to stderr, reads one line; mismatch or non-TTY → `permission_denied`. Never in MCP or
  `engram request`. Later admin commands append to this file.
- Files: settings_store.rs (new), requests.rs, app/mod.rs, cli_admin_ops.rs (new), cli_args.rs (1 line).
- Red tests: app-level `v16_settings_set_requires_operator` (dispatcher with/without operator) and
  CLI `v16_admin_policy_set_refuses_non_tty`. The TTY confirmation path is UNTESTED (needs a pty).
- Amend: "Project settings (unsealed, defaults = v1.5 behaviour) change only via operator commands;
  each change writes a `policy` activity event."

### AW3 — owner pin policy and memory.pin

- New `ChangeOp::MemoryPin {id, pinned: bool}`: new revision of the current one with `pinned`
  changed, `last_touch = now`. Canonical `{"op":"memory.pin","id":…,"pinned":…}`. Unknown or archived
  id → `not_found`; draft → `invalid_input "drafts cannot be pinned"`.
- New `src/store/commit_v16.rs` holds v1.6 commit rules; `apply_commit_changes`
  (`src/store/ledger_commit.rs:88`) calls `enforce_pin_policy(conn, settings, changes, operator)`
  before applying. Under `pinPolicy=owner` and not operator → `permission_denied` when a change sets
  `pinned:true`, or puts/archives/pins an id whose current revision is pinned (touch is allowed).
  Rollback (`src/store/ledger_tx.rs`) whose target snapshot changes the pinned set → same error.
- The operator flag flows app → store as one `CommitPolicy {operator: bool}` argument.
- CLI: `admin pin ID [--off]` (operator confirm). `remember --pin` under owner policy gets hint
  `"pins need the owner: engram admin pin <ID>"`.
- Files: requests.rs, ledger_request.rs, commit_v16.rs (new), ledger_commit.rs, ledger_tx.rs, cli_admin_ops.rs.
- Red test `v16_owner_pin_policy_blocks_agent_pins` (put pinned, archive pinned, rollback, pin op).
- Amend: "With pinPolicy=owner only operator commands change the pinned set."

### AW4 — provisional drafts, session cap, boot filters

- Under `agentWrites=provisional`, every non-operator `memory.put` becomes `draft:true` with
  `expiresAt = min(given, now + draftTtlDays·86400)`; `pinned:true` on it → `invalid_input`. Origin is
  caller-declared, so coercion ignores origin. Receipt `applied.drafted: [ids]` (skipped when empty).
- `sessionWriteCap > 0`: distinct ids written by `session` (index `idx_memory_rev_session`) plus this
  commit's new ids > cap → whole commit `capacity_limit "session write cap <N> reached"`. Puts without
  `session` are not capped. `remember --session S` (default env `ENGRAM_SESSION`) sets it.
- Boot (`ledger_boot.rs`): skip `draft=1` rows and rows with `expires_at ≤ asOf` (expiry is evaluated
  at the request's asOf, so historic snapshots stay reproducible). `bootAgentRows > 0` caps unpinned
  hot rows at N; `BootData.agentRowsOmitted` counts the rest. `memory_search` keeps drafts and expired
  rows but flags them (`draft`, `expired` on `MemorySearchItem`, skipped when false).
- Files: commit_v16.rs, ledger_commit.rs, responses.rs, ledger_boot.rs, cli_remember.rs.
- Red test `v16_provisional_puts_become_drafts_and_leave_boot`; `v16_session_write_cap`.
- Amend: "agentWrites=provisional stores agent memories as expiring drafts excluded from boot and
  match; sessionWriteCap and bootAgentRows are opt-in caps."

### AW5 — dedup, supersede by id, similarIds, boot honours links

- Dedup (provisional only, D6): a put of a new id whose kind, story and exact text hash equal an
  active memory becomes a touch of that memory; receipt `applied.deduplicated: [{requested, existing}]`.
- `supersedes`/`contradicts` items may be memory ids (not 64-hex): resolved to that id's current
  revision at apply time (`verify_revision_links_exist`, `ledger_commit.rs:487`); unknown → `not_found`.
  Stored preimages keep revision hashes, so hashing is unchanged.
- `applied.similar: [{id, similarIds:[≤3]}]` for the first 8 puts of a commit: relaxed FTS
  (`fts_relaxed_query`, FR2) over memory text via `query_memory_fts_text_ids`
  (`src/store/ledger_read.rs:322`, make `pub(crate)`), excluding the put itself. Stored in the receipt.
- Boot hides a memory whose current revision is listed in another active memory's `supersedes`;
  rows named in an active memory's `contradicts` gain `contradictedBy: [ids ≤ 3]`.
- Files: commit_v16.rs, ledger_commit.rs, validate_ops.rs, responses.rs, ledger_boot.rs.
- Red tests `v16_exact_dedup_touches_existing`, `v16_supersede_by_logical_id`, `v16_boot_hides_superseded`.
- Amend: "Links may name memory ids; commits report similarIds; boot honours supersedes/contradicts."

### AW6 — memory.outcome, memory.promote, outcome heat

- `ChangeOp::MemoryOutcome {id, outcome}`: new revision with `outcomes` incremented (saturating at
  1,000,000), `last_touch` unchanged; `contradicted` also sets `verificationStatus=disputed`.
- `ChangeOp::MemoryPromote {id}`: clears `draft` and `expiresAt`. Under `agentWrites=provisional`
  needs operator, else `permission_denied`. Non-draft → idempotent no-op touch-free success.
- Heat (`src/core/heat.rs` `compute_heat` :298): new `compute_heat_with_outcomes(..., outcomes)` =
  base × (2+used) / (2+used+ignored), integer floor; never applied to pins or invariants. Zero
  outcomes give the 1.5 value exactly. Boot/decay call it with stored outcomes.
- CLI: `remember --outcome used|ignored|contradicted --id ID` (agent verb).
- Files: requests.rs, ledger_request.rs, commit_v16.rs, core/heat.rs, cli_remember.rs, ledger_boot.rs.
- Red test `v16_outcomes_scale_heat_and_dispute`; unit test: zero outcomes = 1.5 heat for every kind.
- Amend: "Explicit outcome records (used/ignored/contradicted) scale heat; reads never record them."

### AW7 — review op and admin review/promote/reject

- Op `review {limit?}` (read; default 50 per section) → `ReviewData {drafts, nominated, expiring,
  expired, disputed, contradicted}`; each item `{id, kind, title?, preview (≤ 200 bytes), reason,
  expiresAt?}`; empty sections omitted. Nominated = draft with `used ≥ 2` or every evidence pointer
  `matching` (app passes the verify closure). Expiring = expires within 3 days of asOf.
- New `src/store/review_store.rs`; `ReviewData` in `src/contract/responses_v16.rs` (from RT8).
- CLI: `admin review`, `admin promote ID…`, `admin reject ID…` (reject = `memory.archive`); promote
  and reject run with operator confirmation.
- Files: requests.rs, requests_v16.rs, review_store.rs, responses_v16.rs, app/mod.rs, cli_admin_ops.rs.
- Red test `v16_review_lists_drafts_and_nominations`.
- Amend: "engram admin review lists drafts, nominations, expiring, expired, disputed and contradicted."

### AW8 — handoff resolve and supersede-latest

- Op `handoff_resolve {requestId, id}` → sets `resolved_at`; already resolved → success with
  `alreadyResolved:true`; unknown id → `not_found`. CLI `handoff resolve ID` (FD6 rewrite adds
  `handoff resolve` → hidden `handoff-resolve`).
- `HandoffSaveArgs` gains `supersedeLatest: bool` and `continuesSession?`. With `supersedeLatest`,
  the store picks the newest open handoff whose (story, branch, session) equal the request's
  (`session` may match `continuesSession`); NULL equals NULL. Both `supersedeLatest` and
  `supersedesId` → `invalid_input`. `hash_handoff_save_request` adds the keys only when set.
- CLI `handoff save --supersede-latest [--continues-session S]`.
- Files: requests.rs/requests_v16.rs, ledger_request.rs, handoff_store.rs, app/mod.rs, cli_map.rs,
  cli_admin.rs (rewrite rule, 3 lines).
- Red test `v16_handoff_resolve_and_supersede_latest_scoped` (different branch is never superseded).
- Amend: "handoff_resolve closes one handoff by id; supersedeLatest is scoped by story, branch, session."

### AW9 — handoff tier and `handoff save --auto`

- `HandoffSaveArgs.tier` (`rich` default, `auto`); preimage key only when `auto`. Selection
  (`src/store/handoff_select.rs`, from :260): newest open `rich` first; `auto` only when no open rich.
  `supersedeLatest` from an auto save only matches auto handoffs.
- New `src/source/dirty.rs`: `dirty_state(root) -> DirtyState {branch?, head?, modified, deleted,
  untracked (≤ 20), truncated}` from the gix index vs worktree (`read_git_index_hints`,
  `src/source/git.rs:136`; branch via `repo.head_name()`); stat first, hash only on stat mismatch.
  Staged-only changes are omitted. Ignored files never listed.
- `handoff save --auto [--story] [--session]`: app builds summary `"Auto checkpoint on <branch>: <n>
  modified, <m> deleted, <u> untracked"`, `touchedFiles` (≤ 64), `tier:auto`. Clean →
  `HandoffSaveData.skipped:"clean"`, no write. Same head and file set as the latest auto of the same
  (story, branch, session) → `skipped:"unchanged"`.
- Files: requests.rs, dirty.rs (new), source/mod.rs, handoff_select.rs, app/mod.rs, cli_map.rs.
- Red test `v16_auto_checkpoint_never_shadows_rich`; `v16_auto_checkpoint_skips_clean_and_unchanged`.
- Amend: "Handoffs have tier rich|auto; auto checkpoints never outrank an open rich handoff."
