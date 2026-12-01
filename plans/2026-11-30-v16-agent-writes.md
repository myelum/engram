# engram 1.6 — safe agent writes (W1–W6, B1, F6, F8, H5)

Status: ready (revision 2) · Repo: /mnt/Sabrent/homelab/engram · Branch: feat/v1.6 · Base:
feat/v1.6@fadcab2 · Started: 2026-11-30 · Tracker: plans/2026-11-30-v16-index.md

## Not in scope

Any write from a read path (boot, recall, match and brief stay side-effect free). Automatic promotion.
New MCP tools. Schema changes (FD8). Handoffs (sessions plan).

## Goal

Agents write freely but safely: opt-in drafts with expiry, session caps, dedup, owner-only pins,
explicit outcomes that steer heat, and owner review. Defaults keep 1.5 behaviour (D5). Common rules:
index. New commit rules live in `src/store/commit_v16.rs`; memory apply code in `commit_memory.rs`.

## Atoms

| Atom | Component | Role | Effort | After | Check | Status |
| --- | --- | --- | --- | --- | --- | --- |
| AW1a | boot row fields + scoped-pin omission (F6, H5) | api-builder (gemini-4-neon via agy) | high | FD9 | worker gate | done 78ee28a |
| AW1b | remember: title, structured evidence, dead_end (F8) | api-builder (gemini-4-neon via agy) | medium | FD9 | worker gate | done 18f6220 |
| AW1c | inspect + search fields, relocated status (F8, H1 base) | api-builder (gemini-4-neon via agy) | high | FD9 | worker gate | done 59d709c |
| AW2a | settings ops + operator capability (W3 base) | api-builder (gemini-4-neon via agy) | xhigh | FD8, FD12, FD14 | worker gate | done 468f1d4 |
| AW2b | admin operator CLI (W3, S3) | api-builder (gemini-4-neon via agy) | high | AW2a, FD9 | worker gate | done f587c8a |
| AW3a | owner pin policy + memory.pin (W3) | api-builder (gemini-4-neon via agy) | xhigh | FD9, AW2a | worker gate | done d3eb7bc |
| AW4a | provisional drafts + session cap (W1, W5) | api-builder (gemini-4-neon via agy) | xhigh | AW3a | worker gate | done 4abb38b |
| AW4b | boot and search filters (W1) | api-builder (gemini-4-neon via agy) | high | AW1a, AW2a | worker gate | done 7dea8e5 |
| AW5a | dedup, links by id, similar (W4, B1) | api-builder (gemini-4-neon via agy) | high | AW4a, FR2b | worker gate | done 27948aa |
| AW5b | boot honours supersedes/contradicts (B1) | api-builder (gemini-4-neon via agy) | medium | AW1a, AW4b | worker gate | done aee7a60 |
| AW6a | apply memory.outcome + memory.promote (B1, W2) | api-builder (gemini-4-neon via agy) | high | AW3a | worker gate | done 3f92181 |
| AW6b | outcome heat (B1) | api-builder (gemini-4-neon via agy) | high | AW1a, AW6a | worker gate | done fbd905c |
| AW7 | review op (W2, W6) | api-builder (gemini-4-neon via agy) | high | AW4a, AW6a, FD13 | worker gate | done c3294b8 |
| RM1 | remember flags: session, outcome, anchor, predicate (W5, R7, B4) | api-builder (gemini-4-neon via agy) | high | AW1b, AW3a, AW4a, AW6a, RT2a, RT3a | worker gate | done f5328a9 |

### AW1a — boot row fields and scoped-pin omission

- `BootHotItem` (`src/contract/responses.rs:21`) gains, after existing fields: `title?`, `pinned`
  (only when true), `origin?` (omitted when `"agent"`), `verificationStatus?` (omitted when
  `unverified`), `contradictedBy` (skipped when empty; AW5b fills it).
- `BootCandidate` (`src/core/boot.rs:29`) gains `title, origin, verification, scoped, draft,
  expires_at, outcomes, contradicted_by`; filled at `ledger_boot.rs:92`. Literals: `boot_rank.rs:28,41`,
  `ledger_resume.rs:417`, `commit_memory.rs` (`validate_pins_on_commit`).
- `BootData` (`responses.rs:67`) gains, last: `scopedOmitted`, `agentRowsOmitted` (u32, skipped when 0).
- H5 (DEC-3a0b1756): global boot (no story, no epic) drops candidates with `pinned && scoped` and counts
  them in `scopedOmitted`; scoped unpinned rows stay. Story/epic boots keep 1.5 (`ledger_boot.rs:96`).
- Title display: when `title` is set and text starts with `title + "\n"`, emit text without it.
- Budget: when pins fit only in the 1.5 row shape, emit pinned rows in that shape. Test both paths.
- Files: responses.rs, core/boot.rs, boot_rank.rs, ledger_boot.rs. Wiring: ledger_resume.rs, commit_memory.rs.
- Red tests `v16_boot_rows_expose_title_pinned_origin`, `v16_scoped_pins_not_in_global_boot` (also
  asserts a scoped unpinned row stays and story boot is unchanged).
- Emits: `title`, `pinned`, `origin`, `verificationStatus`, `contradictedBy` on rows; `scopedOmitted`,
  `agentRowsOmitted`. Amend: "Boot rows may carry title, pinned, origin, verificationStatus. Global
  boot omits scoped pins (`scopedOmitted`); story and epic boots are unchanged."

### AW1b — remember: title, structured evidence, dead_end

- `CliMemoryKind` (`src/transport/cli_values.rs:10`) gains `DeadEnd` (`dead-end`, maps to
  `MemoryKind::DeadEnd`); fix the stale kind list in help (`cli_args.rs:93`).
- `cli_remember.rs`: `--title T` sets `memory.put.title` (text keeps today's folding). Every
  `--evidence` pointer is structured: first → `evidence`, rest → `extraEvidence`; > 8 → `invalid_input
  "at most 8 --evidence pointers"`. `PATH:S-E` sets `firstLine`/`lastLine` and keeps symbol `L{S}-L{E}`.
  The `[evidence: …]` text suffix is gone.
- Files: cli_remember.rs, cli_values.rs, cli_args.rs. Red test `v16_remember_title_evidence_dead_end`.
- Emits: none (stored fields only). Amend: "remember stores up to 8 structured evidence pointers and
  accepts kind dead-end."

### AW1c — inspect and search fields, relocated status

- `EvidenceFreshness` (`responses.rs:338`) gains `Relocated` (`"relocated"`); `core/resume.rs:163`
  maps it like `Matching`. New `EvidenceProbe {freshness, relocated_to: Option<(u32,u32)>}`.
- `inspect` (`ledger_inspect.rs:132`) takes an evidence closure `FnMut(&EvidenceRef) -> EvidenceProbe`
  and a predicate closure `FnMut(&Predicate) -> PredicateStatus`; app (`app/mod.rs:234`) passes
  `verify_evidence` (relocation arrives in RT2a) and a closure returning `Unknown` (RT3a fills it).
- `InspectMemoryItem` (`responses.rs:348`) gains `title?`, `extraEvidence: [{path, symbol?, blob,
  firstLine?, lastLine?, status}]`, `relocatedTo?`, `predicateStatus?` (in `inspect_items.rs`).
- `MemorySearchItem` (`responses.rs:81`) gains `title?`, `draft`, `expired` (skipped when false).
- Files: inspect_items.rs, ledger_inspect.rs, responses.rs, ledger_read.rs, core/resume.rs. Wiring: app/mod.rs.
- Red test `v16_inspect_shows_extra_evidence_and_title`.
- Emits: those fields. Amend: "inspect shows every evidence pointer with its status."

### AW2a — settings ops and operator capability

- `src/store/settings_store.rs`: `load_settings_tx(&Connection) -> Settings` (missing keys → D5);
  `set_setting_tx(conn, key, value, now, request_id) -> bool changed` upserts and inserts an
  `activity_events` row `kind='policy'` at the current head with `request_id`.
- `src/app/settings.rs` fills the FD12 stubs: `settings` → `SettingsData`; `settings_set` →
  `SettingsSetData{key, value, changed}`, idempotent by value (no receipt replay).
- `Capabilities` (`app/mod.rs:36`) gains `operator: bool` (false in `full()`/`read_only()`, new
  `operator()`); literal `cli_ops.rs:391`. `settings_set` without operator → `permission_denied`, hint
  `"run engram admin policy set <key> <value> in a terminal"`.
- Files: settings_store.rs, app/settings.rs, app/mod.rs. Wiring: cli_ops.rs.
- Red test `v16_settings_set_requires_operator` (dispatcher with and without operator).
- Emits: new ops only. Amend: "Project settings (unsealed, defaults = v1.5) change only via operator
  commands; each change writes a `policy` activity event."

### AW2b — admin operator CLI

- `src/transport/cli_admin_ops.rs`: `AdminCommand` (hidden, flattened into `Command`): `policy show`,
  `policy set KEY VALUE`, `pin ID [--off]` (commit `memory.pin`), `review [--limit]`, `promote ID…`
  (`memory.promote`), `reject ID…` (`memory.archive`), `capture [--commits N] [--test-name T
  --test-outcome pass|fail --test-path P]`, `quirk list|add TEXT [--tag T]…|remove ID`.
- These need `via_admin` (FD6); without the `admin` prefix → exit 2 `"use engram admin <cmd>"`.
- `confirm_operator(project_id)`: stdin and stderr `IsTerminal`, prompt `Type the first 8 characters
  of project <id> to confirm:` on stderr, one line; mismatch or non-TTY → `permission_denied`. Required
  for policy set, pin, promote, reject, quirk add, quirk remove; success sets `Capabilities.operator`.
  `admin commit`, `admin rollback`, `request`, MCP never get operator.
- Files: cli_admin_ops.rs, cli_args.rs, cli.rs.
- Red tests `v16_admin_policy_set_refuses_non_tty`, `v16_operator_cmds_need_admin_prefix`. TTY path UNTESTED.
- Emits: none. Amend: "engram admin policy|pin|review|promote|reject|capture|quirk; operator commands
  confirm on a terminal."

### AW3a — owner pin policy and memory.pin

- `commit_memory.rs` `apply_memory_pin`: new revision with `pinned` changed, `last_touch = now`;
  unknown/archived → `not_found`; draft → `invalid_input "drafts cannot be pinned"`.
- `commit_v16.rs`: `enforce_pin_policy(conn, &Settings, changes, CommitPolicy{operator})`, called at
  the start of `apply_commit_changes` (`ledger_commit.rs:88`). Under `pinPolicy=owner` without operator
  → `permission_denied` when a change sets `pinned:true` or puts/archives/pins an id whose current
  revision is pinned (touch allowed). Rollback (`ledger_tx.rs`) changing the pinned set → same error.
- `LedgerStore` (`store/ledger.rs`) gains `operator: bool` via `set_operator`; the app sets it from caps.
- Files: commit_v16.rs, commit_memory.rs, ledger_commit.rs, ledger_tx.rs, store/ledger.rs.
- Red test `v16_owner_pin_policy_blocks_agent_pins` (put pinned, archive pinned, rollback, pin op).
- Emits: none. Amend: "With pinPolicy=owner only operator commands change the pinned set."

### AW4a — provisional drafts and session cap

- `agentWrites=provisional`: every non-operator `memory.put` becomes `draft:true`, `expiresAt =
  min(given, now + draftTtlDays·86400)`; `pinned:true` → `invalid_input`. Origin is ignored.
- `sessionWriteCap > 0`: distinct ids written by `session` (`idx_memory_rev_session`) plus this
  commit's new ids > cap → whole commit `capacity_limit "session write cap <N> reached"`. No session → no cap.
- `CommitAppliedSummary` (`responses.rs:247`) gains `drafted`, `deduplicated`, `similar` (skipped when
  empty; AW5a fills the last two).
- Files: commit_v16.rs, ledger_commit.rs, responses.rs.
- Red tests `v16_provisional_puts_become_drafts`, `v16_session_write_cap`.
- Emits: `applied.drafted|deduplicated|similar`. Amend: "agentWrites=provisional stores agent memories
  as expiring drafts; sessionWriteCap is an opt-in cap."

### AW4b — boot and search filters

- Boot (`ledger_boot.rs`) skips `draft` and `expires_at ≤ asOf` rows (historic asOf stays
  reproducible). `bootAgentRows > 0` caps unpinned rows of origin `agent` at N; the rest go to
  `agentRowsOmitted` (`core/boot.rs`). `memory_search` keeps them and sets `draft`/`expired` (AW1c).
- Files: ledger_boot.rs, core/boot.rs, ledger_read.rs. Red test `v16_drafts_and_expired_leave_boot`.
- Emits: as AW1a/AW1c. Amend: "Boot excludes drafts and expired memories; bootAgentRows caps agent rows."

### AW5a — dedup, links by id, similar

- Dedup (provisional only, D6): a put of a new id whose kind, story, scopePaths, primary evidence path
  and exact text hash equal an active memory becomes a touch of it; `applied.deduplicated:
  [{requested, existing}]`.
- `supersedes`/`contradicts` items: a 64-hex value is a revision when one exists, else a memory id;
  other values are memory ids. Ids resolve to the current revision in the in-commit state (earlier
  changes of the same commit count); unknown → `not_found`. Stored preimages keep revision hashes.
- `applied.similar: [{id, similarIds ≤ 3}]` for the first 8 puts: `relaxed_terms` (FR2a) over memory
  FTS via `query_memory_fts_text_ids` (`ledger_read.rs`, `pub(crate)`), excluding the put itself.
- Files: commit_v16.rs, commit_memory.rs, validate_ops.rs, ledger_read.rs.
- Red tests `v16_exact_dedup_touches_existing`, `v16_links_by_id_resolve_in_commit`.
- Emits: as AW4a. Amend: "Links may name memory ids; commits report similar ids."

### AW5b — boot honours links

- Boot hides a memory whose current revision is in another active memory's `supersedes`; rows named
  in an active memory's `contradicts` get `contradictedBy` (≤ 3 ids).
- Files: ledger_boot.rs. Red test `v16_boot_hides_superseded`. Emits: `contradictedBy`.
- Amend: "Boot honours supersedes and contradicts."

### AW6a — apply memory.outcome and memory.promote

- `apply_memory_outcome`: new revision, `outcomes` incremented (saturating 1,000,000), `last_touch`
  unchanged; `contradicted` also sets `verificationStatus=disputed`.
- `apply_memory_promote`: clears `draft` and `expiresAt`; under provisional needs operator
  (`permission_denied`); a non-draft → success, no new revision.
- Files: commit_v16.rs, commit_memory.rs. Red test `v16_outcome_and_promote_apply`. Emits: none.

### AW6b — outcome heat

- `compute_heat_with_outcomes(.., outcomes)` in `core/heat.rs`: base × (2+used) / (2+used+ignored),
  integer floor; never for pins or invariants; zero outcomes = 1.5 value. Callers:
  `boot_rank.rs:37`, `ledger_read.rs:208`, `ledger_resume.rs:436`; outcomes loaded in `ledger_boot.rs`.
- Files: heat.rs, boot_rank.rs, ledger_boot.rs, ledger_read.rs, ledger_resume.rs.
- Red test `v16_outcomes_scale_heat`; unit: zero outcomes equal 1.5 heat for every kind.
- Emits: none. Amend: "Explicit outcomes scale heat; reads never record them."

### AW7 — review op

- `src/store/review_store.rs` + `src/app/review.rs` fill the `review` stub → `ReviewData` (FD13):
  drafts; nominated (draft with `used ≥ 2` or every evidence `matching`, via the app verify closure);
  expiring (within 3 days of asOf); expired; disputed; contradicted. ≤ limit per section, preview ≤
  200 bytes.
- Files: review_store.rs, app/review.rs. Red test `v16_review_lists_drafts_and_nominations`.
- Emits: new op only. Amend: "engram admin review lists drafts, nominations, expiring, expired,
  disputed and contradicted memories."

### RM1 — remember flags

- `CliRememberArgs` (`cli_values.rs`): `--session S` (env `ENGRAM_SESSION`), `--outcome
  used|ignored|contradicted` with `--id ID` (commit `memory.outcome`), `--anchor PATH#SYMBOL[@LINE]`,
  `--predicate TYPE:PATH[#SYMBOL]` or `literal_absent:PATH=LITERAL`. `--kind`, `--title`, `--text`
  become `required_unless_present = "outcome"`; `--outcome` conflicts with them.
- `--anchor`: one exact outline match → primary evidence with span (`source.span_for`, RT2a); several
  without `@LINE` → `invalid_input` listing lines; none → `not_found`; `--evidence` then goes extra.
- `--pin` under `pinPolicy=owner` → hint `"pins need the owner: engram admin pin <ID>"`.
- Files: cli_remember.rs, cli_values.rs. Red test `v16_remember_outcome_anchor_predicate_session`.
- Emits: none. Amend: "remember accepts --session, --outcome, --anchor and --predicate."
