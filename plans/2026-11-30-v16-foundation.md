# engram 1.6 — foundation (splits, CLI shape, types, migration v6, wire, cache 5, scaffold)

Status: ready (revision 2) · Repo: /mnt/Sabrent/homelab/engram · Branch: feat/v1.6 · Base:
feat/v1.6@fadcab2 · Started: 2026-11-30 · Tracker: plans/2026-11-30-v16-index.md

## Not in scope

Behaviour that uses the new columns or ops (later plans). MCP changes (FR3). Any second migration or
cache bump (D1). Docs (SF9).

## Goal

Make room in over-limit modules, set the agent CLI shape, land every schema change once (ledger v6,
cache format 5) and declare every new op, response type and module once (D16), so feature slices in
one wave never share a file. Common rules, gate and stop rules: index "Common rules".

## Atoms

| Atom | Component | Role | Effort | After | Check | Status |
| --- | --- | --- | --- | --- | --- | --- |
| FD1 | core splits (F12) | api-builder (gemini-4-neon via agy) | high | — | worker gate | done 0111714 |
| FD2 | contract splits (F12) | api-builder (gemini-4-neon via agy) | high | — | worker gate | done 7fbe735 |
| FD3 | store splits (F12) | api-builder (gemini-4-neon via agy) | high | — | worker gate | done f21b531 |
| FD4 | handoff/recall splits (F12) | api-builder (gemini-4-neon via agy) | high | FD3 | worker gate | done 5620fcd |
| FD5 | transport splits (F12) | api-builder (gemini-4-neon via agy) | high | — | worker gate | done 5cb0b9e |
| FD6 | CLI shape: verbs + admin (S1, S3, R3) | api-builder (gemini-4-neon via agy) | high | FD5 | worker gate | done 5e23438 |
| FD7 | contract types v1.6 | api-builder (gemini-4-neon via agy) | high | FD2 | worker gate | done fadcab2 |
| FD8 | ledger migration v6 + preimages | api-builder (gemini-4-neon via agy) | xhigh | FD7, FD11 | worker gate | done b70f320 |
| FD9 | memory wire: put fields, new change ops, span digest | api-builder (gemini-4-neon via agy) | high | FD8, FD12 | worker gate | done 9d62a74 |
| FD10 | cache format 5 (F5, R7 data) | api-builder (gemini-4-neon via agy) | high | FD4 | worker gate | done e88fa78 |
| FD11 | store splits II: commit and inspect (F12) | api-builder (gemini-4-neon via agy) | high | FD4 | worker gate | done a20325c |
| FD12 | op wire + app stubs (D16) | api-builder (gemini-4-neon via agy) | high | FD7 | worker gate | done d881aec |
| FD13 | v1.6 response types (D16) | api-builder (gemini-4-neon via agy) | high | FD7 | worker gate | done 9934f12 |
| FD14 | module skeletons (D16) | api-builder (gemini-4-neon via agy) | medium | FD6, FD10, FD11 | worker gate | done 64482a9 |

## Facts from finished slices (later slices depend on these)

- FD1: digests and canonicals live in `src/core/ledger_request.rs`; boot ranking in `src/core/boot_rank.rs`.
- FD2: field validators in `src/contract/fields.rs`; per-op commit validators in
  `src/contract/validate_ops.rs`. `decode_operation` (`validate.rs:144`) and `validate_brief`
  (`validate.rs:306`) stay in `validate.rs`.
- FD3: `StoredMemoryRev` and rev I/O in `src/store/rev_store.rs`; paging in `src/store/ledger_page.rs`.
- FD4: selection helpers in `src/store/handoff_select.rs` (145); `src/source/recall_pack.rs` (107).
  `handoff_store.rs` stays at 536 product lines: new handoff logic goes to `handoff_v16.rs` (FD14).
- FD5: value enums (`CliMemoryKind` :10) and `CliRememberArgs`/`CliHandoffSaveArgs` live in
  `src/transport/cli_values.rs`; mapping in `src/transport/cli_map.rs`.
- FD7 (fadcab2): `EvidenceRef` has `firstLine`/`lastLine`/`spanHash` with validation in
  `validate_ops.rs`; `MemoryKind::DeadEnd`; `cli_remember.rs` maps DeadEnd to prefix `DE`;
  `src/contract/types_v16.rs` (MemoryOutcome, OutcomeCounts, Predicate, HandoffTier, SettingKey,
  SettingValue, Settings with D5 defaults); `requests_v16.rs` has `SettingsSetArgs` + `validate()`.
  Not done by FD7: request-digest span keys (FD9), `CliMemoryKind::DeadEnd` (AW1b).

### FD6 — CLI shape: verbs plus admin

- Advertised top level: `brief`, `recall`, `remember`, `handoff`, `admin` (SF1 adds `ticket`). Every
  other `Command` variant gets `#[command(hide = true)]` and keeps working.
- New `src/transport/cli_admin.rs`: `rewrite_argv(Vec<OsString>) -> (Vec<OsString>, bool)`. The bool is
  `via_admin`: true exactly when the first positional (after global flags `--root V`, `--root=V`,
  `--budget|--max-tokens V`, `--budget-bytes|--max-bytes V`, `--read-only`) was `admin`, which is
  removed. `handoff save` becomes `handoff-save`. `via_admin` is passed into `run` (`cli.rs:28`), unused.
- `engram admin` / `engram admin --help` print `ADMIN_COMMANDS: &[(&str,&str)]` (boot, outline,
  memory-search, decay, ready, index, commit, rollback, history, diff, claim, heartbeat, release,
  claims, activity, inspect, init, status, check, backup, restore, migrate, revoke, request, mcp), exit
  0. `engram admin admin` → usage error, exit 2.
- `brief --story S --resume [--snapshot] [--as-of]` → `OperationV1::Resume`; with `--markdown` → exit 2.
  `recall --memories QUERY [--kind] [--limit]` → `memory_search` op.
- Files: cli.rs, cli_args.rs, cli_admin.rs (new), cli_map.rs, transport/mod.rs.
- Red test `v16_admin_alias_is_byte_identical`: `status`, `boot`, `outline --path src/lib.rs`, `claims`
  equal their `admin` form byte for byte; `brief --story S --resume` equals `resume --story S`.
- Emits: none. Amend: "v1.6 CLI: agent verbs brief, recall, remember, handoff, ticket; operator
  commands under `engram admin`; v1.0–1.5 spellings remain hidden aliases with identical output."

### FD8 — ledger migration v6 and preimages

- `src/store/migrations.rs` (535): `const LEDGER_V6_SQL` stays in this file; append it to
  `LEDGER_MIGRATIONS` (:26), `LEDGER_USER_VERSION = 6` (:17). Exact DDL:
  ```sql
  ALTER TABLE memory_rev ADD COLUMN title TEXT;
  ALTER TABLE memory_rev ADD COLUMN evidence_span_json TEXT;
  ALTER TABLE memory_rev ADD COLUMN extra_evidence_json TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE memory_rev ADD COLUMN draft INTEGER NOT NULL DEFAULT 0 CHECK (draft IN (0, 1));
  ALTER TABLE memory_rev ADD COLUMN expires_at INTEGER;
  ALTER TABLE memory_rev ADD COLUMN session TEXT;
  ALTER TABLE memory_rev ADD COLUMN outcomes_json TEXT;
  ALTER TABLE memory_rev ADD COLUMN predicate_json TEXT;
  CREATE INDEX idx_memory_rev_session ON memory_rev(session) WHERE session IS NOT NULL;
  ALTER TABLE handoffs ADD COLUMN tier TEXT NOT NULL DEFAULT 'rich' CHECK (tier IN ('rich', 'auto'));
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL) STRICT;
  ```
- `MemoryRevPreimage` (`src/core/ledger.rs:58`) gains `title: Option<String>`, `extra_evidence:
  Vec<EvidenceRef>`, `draft: bool`, `expires_at: Option<i64>`, `session: Option<String>`, `outcomes:
  OutcomeCounts`, `predicate: Option<Predicate>`. `hash_memory_rev` inserts `title`, `extraEvidence`,
  `draft:true`, `expiresAt`, `session`, `outcomes`, `predicate` only when non-default; evidence objects
  add `firstLine`/`lastLine`/`spanHash` only when `Some` (D2).
- `StoredMemoryRev`, `insert_memory_rev`, `load_memory_rev` (`src/store/rev_store.rs`) read and write
  the columns (span fields in `evidence_span_json`); `apply_memory_put` and `preimage_from_stored`
  (in `src/store/commit_memory.rs` after FD11) fill defaults / copy them. NULL, `'[]'`, 0 → defaults.
- Downgrade blocks: `tests/conformance_v11.rs:602`, `tests/conformance_v12.rs:1075` and `:1240` (drop
  the index, v6 columns and `settings`; version asserts become 6).
- Files: migrations.rs, core/ledger.rs, rev_store.rs, commit_memory.rs (+ the two test files).
- Red test `v16_v5_to_v6_migrate_keeps_hashes`: init, write memories and a handoff, downgrade to v5,
  `migrate --backup-dir`, then `check` passes and every rev hash is unchanged; unit golden: a
  default-field preimage hashes to the existing 1.5 golden (`core/ledger.rs` tests).
- Emits: none. Amend: "Ledger schema v6 (migration 6, checksummed): optional memory_rev fields,
  handoffs.tier, settings. New preimage keys appear only when non-default; v1–v5 hashes are unchanged."
- Stop: any existing golden changes.

### FD9 — memory wire: put fields, new change ops, span digest

- `ChangeOp::MemoryPut` (`src/contract/requests.rs:210`) gains `#[serde(default)]` `title` (≤ 160
  bytes, no newline), `extraEvidence` (≤ 7 `EvidenceRef`), `draft`, `expiresAt` (RFC 3339 UTC →
  seconds at validation), `session` (1–128 bytes, `^[A-Za-z0-9_.:-]+$`), `predicate` (`Predicate`).
- New `ChangeOp` variants (tag `type`): `memory.pin {id, pinned}`, `memory.outcome {id, outcome:
  MemoryOutcome}`, `memory.promote {id}`. Canonicals in `ledger_request.rs` (`{"type":…,"id":…,…}`).
- `validate_ops.rs`: extraEvidence items use the FD7 evidence rules; `dead_end` needs `expiresAt` or
  ≥ 1 evidence pointer; `predicate` only on `invariant`; `draft:true` + `pinned:true` → `invalid_input`.
- Digest fix (FD7 review): the evidence canonical in `memory_put_canonical` (`ledger_request.rs:213`)
  adds `firstLine`, `lastLine`, `spanHash` only when `Some`; each new put key only when present.
- `commit_memory.rs`: `apply_memory_put` maps the fields into the preimage (expiry vs `as_of`: past →
  `invalid_input "expiresAt is in the past"`); stubs `apply_memory_pin/outcome/promote` return
  `invalid_input "<type> is not available yet"`. Dispatch arms in `apply_single_change`
  (`ledger_commit.rs:274`, wiring).
- Not here (FD7 did it): `EvidenceRef` literals, `DE` prefix, span validation.
- Files: requests.rs, validate_ops.rs, ledger_request.rs, commit_memory.rs. Wiring: ledger_commit.rs.
- Red tests `v16_memory_put_new_fields_roundtrip`, `v16_span_keys_change_request_digest` (two
  requests differing only in span get different digests; a span-free 1.5 request keeps its golden).
- Emits: none. Amend: "commit accepts memory.put title, extraEvidence (≤ 7), draft, expiresAt,
  session, predicate, and change types memory.pin, memory.outcome, memory.promote."

### FD10 — cache format 5

- `CACHE_FORMAT_VERSION = 5` (`src/store/cache.rs:18`). DDL in `src/store/cache_rows.rs`:
  `files.path_parts TEXT NOT NULL DEFAULT ''`; new `file_path_fts(path_parts)` with `content='files'`,
  `content_rowid='rowid'` plus insert/update/delete triggers; `symbols.span_hash TEXT`;
  `cache_meta.full_index_at INTEGER`. `symbol_fts` and its bm25 weights stay unchanged (1.5 ranking).
- `path_parts_text(rel_path)` in `src/core/ident.rs`: split on `/ . _ -` and camel case via
  `split_identifier` (:7), lowercase, dedup, space-joined.
- New `src/source/span.rs`: `span_hash(content: &[u8], first: u32, last: u32) -> Option<String>` =
  lowercase hex SHA-256 of `"engram.v1.span" ‖ 0x00 ‖ L`, where L is lines first..=last (1-based),
  each without its `\n` and with one trailing `\r` removed, joined by `\n`, no trailing `\n`. Out of
  range → `None`. Plus `span_hashes_for(content, &mut [CachedSymbolRow])`.
- `build_cached_rows` (`src/source/discovery.rs:526`, file at 574 lines) calls it in ≤ 5 lines;
  `insert_file_symbols_tx` (`src/store/cache_ops.rs:286`) writes `span_hash` and `path_parts`.
- Files: cache.rs, cache_rows.rs, ident.rs, span.rs (new). Wiring: cache_ops.rs, discovery.rs,
  source/mod.rs (`mod span;`).
- Red test `v16_cache_v5_path_parts_and_span_hash`; unit golden for `span_hash` (LF vs CRLF equal).
- Latency: run `warm_single_file_refresh_latency_gate_zero_stale_hits` 5× on base and slice in release
  mode; report both medians (report only).
- Emits: none. Amend: "Cache format 5 adds path-part tokens (separate FTS table), per-symbol span
  hashes and full_index_at."

### FD11 — store splits II (mechanical)

- `src/store/ledger_commit.rs` (548): move `apply_memory_lifecycle` :341 through the end
  (`apply_memory_put`, `preimage_from_stored`, `verify_revision_links_exist`, `validate_pins_on_commit`)
  to new `src/store/commit_memory.rs`.
- `src/store/ledger_inspect.rs` (545): move `inspect_memory_item` :263, `inspect_ticket_item` :307,
  `load_story_view_extras` :384 to new `src/store/inspect_items.rs`.
- Files: ledger_commit.rs, commit_memory.rs, ledger_inspect.rs, inspect_items.rs, store/mod.rs.
- Rules as FD1–FD5: verbatim moves, `pub(crate)` visibility allowed, all tests unchanged. Emits: none.

### FD12 — op wire and app stubs

- `OperationV1` (`requests.rs:30`) gains `Settings(SettingsArgs)`, `SettingsSet(SettingsSetArgs)`,
  `Review(ReviewArgs)`, `HandoffResolve(HandoffResolveArgs)`, `Match(MatchArgs)`, `Impact(ImpactArgs)`,
  `Capture(CaptureArgs)`, `QuirkList(QuirkListArgs)`, `QuirkAdd(QuirkAddArgs)`, `QuirkRemove(QuirkRemoveArgs)`;
  wire names `settings settings_set review handoff_resolve match impact capture quirk_list quirk_add
  quirk_remove`. `requires_write` (:97) adds settings_set, handoff_resolve, capture, quirk_add,
  quirk_remove. `decode_operation` (`validate.rs:144`) arms call each struct's `validate()`.
- Arg structs in `requests_v16.rs` (camelCase, `deny_unknown_fields`): Settings `{}`; Review `{limit?
  1..=200}` (default 50); HandoffResolve `{requestId uuid, id ^[0-9]{1,20}$}`; Match `{path (evidence
  path rules), exclude? ≤ 64 × 64-hex}`; Impact `{paths 1..=32}`; Capture `{requestId, commits?
  1..=20, test? {name 1..=200, outcome pass|fail, path}}`, at least one of commits/test; QuirkList
  `{}`; QuirkAdd `{requestId, text 1..=300 bytes, tags? ≤ 4 × ^[a-z0-9_-]{1,32}$}`; QuirkRemove
  `{requestId, id ^Q-[0-9a-f]{8}$}`.
- New app files `src/app/{settings,review,handoff_ops,match_op,impact,capture,quirks}.rs`, each an
  `impl AppDispatcher` stub `fn <op>_op(&mut self, args, budget) -> Result<String, DomainError>`
  returning `invalid_input "<op> is not available in this build"`; plus header-only `app/task.rs`.
  `execute_op` (`app/mod.rs:193`) handles them in the first match with `return`; the second match's
  pass-through arm (:263) lists them. Extend every other exhaustive `OperationV1` match (`rg`).
- Files: requests.rs, requests_v16.rs, validate.rs, app/mod.rs, the 8 new app files (stubs).
  Scaffold exception: ~260 lines allowed, no logic.
- Red test exempt; test `v16_new_ops_decode_and_report_not_available` (`engram request` per op).
- Emits: new op names only. Amend: none (features carry it).

### FD13 — v1.6 response types

- New `src/contract/responses_v16.rs` (Serialize, camelCase, `Option`/empty fields skipped):
  `SettingsData{settings}`, `SettingsSetData{key, value, changed}`; `ReviewItem{id, kind, title?,
  preview, reason, expiresAt?}`, `ReviewData{drafts, nominated, expiring, expired, disputed,
  contradicted}`; `HandoffResolveData{id, alreadyResolved}`; `MatchItem{id, rev, kind, title?, text,
  reason: MatchReason scope|anchor|deadEnd|invariant, status?}`, `MatchData{items, omitted, quirks,
  quirksError?}`; `PredicateStatus` (holds|violated|unknown); `ImpactItem{path, manifest?, ecosystem?,
  commands, unsafeName}`, `ImpactData{items, unknown}`; `CaptureData{head, created, existing}`;
  `QuirkItem{id, text, tags, addedAt}`, `QuirkListData{items}`; `CommitFactItem{id, summary, time,
  paths, truncated}`; `TaskBriefData{task, symbols, memories, test?, commits, quirks, omitted}`;
  `DirtyBriefData{clean, hint?, branch?, modified, deleted, untracked, files, latestHandoff?, quirks}`
  with `DirtyFileItem{path, memories, symbols}`.
- Files: responses_v16.rs, contract/mod.rs. Unit test: each type serialises empty fields away.

### FD14 — module skeletons

- Header-only modules (one `//!` line naming the owner slice), declared in their parent mod.rs:
  core `query predicate matching task_brief`; store `settings_store commit_v16 review_store
  match_store quirks status_v16 handoff_v16 claim_rules`; source `graph anchor facts impact commits
  dirty`; transport `cli_admin_ops cli_ticket cli_handoff cli_init cmdlog`. `#[allow(dead_code)]` is not needed.
- Files: core/mod.rs, store/mod.rs, source/mod.rs, transport/mod.rs + 23 empty files. Emits: none.
