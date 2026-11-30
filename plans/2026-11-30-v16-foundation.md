# engram 1.6 — foundation (splits, CLI shape, types, migration v6, wire, cache 5)

Status: draft · Repo: /mnt/Sabrent/homelab/engram · Branch: feat/v1.6 · Base: 381c29f · Started:
2026-11-30 · Tracker: plans/2026-11-30-v16-index.md

## Not in scope

Behaviour that uses the new columns (later plans). MCP changes (FR3). Any second migration or cache bump.

## Goal

Make room in over-limit modules, set the agent CLI shape, and land every schema change once:
ledger v6 (D1, D2) and cache format 5. Common rules, gate G and stop rules: index "Common rules".

## Atoms

| Atom | Component | Role | Effort | After | Check | Status |
| --- | --- | --- | --- | --- | --- | --- |
| FD1 | core splits (F12) | api-builder (gemini-4-neon via agy) | high | — | gate G | todo |
| FD2 | contract splits (F12) | api-builder (gemini-4-neon via agy) | high | — | gate G | todo |
| FD3 | store splits (F12) | api-builder (gemini-4-neon via agy) | high | — | gate G | todo |
| FD4 | handoff/recall splits (F12) | api-builder (gemini-4-neon via agy) | high | FD3 | gate G | todo |
| FD5 | transport splits (F12) | api-builder (gemini-4-neon via agy) | high | — | gate G | todo |
| FD6 | CLI shape: verbs + admin (S1, S3, R3) | api-builder (gemini-4-neon via agy) | high | FD5 | gate G | todo |
| FD7 | contract types v1.6 | api-builder (gemini-4-neon via agy) | high | FD2 | gate G | todo |
| FD8 | ledger migration v6 + preimages | api-builder (gemini-4-neon via agy) | xhigh | FD1, FD3, FD7 | gate G | todo |
| FD9 | memory.put wire fields | api-builder (gemini-4-neon via agy) | high | FD8 | gate G | todo |
| FD10 | cache format 5 (F5, R7 data) | api-builder (gemini-4-neon via agy) | high | FD4 | gate G | todo |

FD1–FD5 are mechanical moves: no behaviour change, red test exempt, every existing test passes
unchanged (imports only). Move code verbatim, add `pub use` re-exports so call sites keep compiling,
declare the module in the parent `mod.rs`. Visibility may widen to `pub(crate)`; stop if a moved item
needs any other signature change.

### FD1 — core splits

- `src/core/ledger.rs` (799; 676 product): move request digests and canonical helpers
  (`hash_changes` :256 through `ticket_patch_canonical` :631 and its tail) to new
  `src/core/ledger_request.rs`; `pub use` them from `ledger.rs`. Golden tests at :682/:761 stay.
- `src/core/boot.rs` (1039; 550 product): move `partition_and_rank` :462 and
  `classify_ordinary_memory` :524 to new `src/core/boot_rank.rs`. Add both modules to `src/core/mod.rs`.
- Check: gate G; `ledger.rs` product lines ≤ 450.

### FD2 — contract splits

- `src/contract/types.rs` (694): move field validators (:440 to end) to new `src/contract/fields.rs`.
- `src/contract/validate.rs` (676; 623 product): move per-op validators from `validate_memory_put`
  :466 to end of product code into new `src/contract/validate_ops.rs`. Keep `decode_operation` :144
  and `validate_request` :262 in place. Update `src/contract/mod.rs` (fields public, validate_ops private).
- Check: gate G; both source files ≤ 450 product lines.

### FD3 — store splits

- `src/store/ledger_sets.rs` (650): move `StoredMemoryRev`, `StoredTicketRev` (:19–:60 area) and
  `intern_memory_text` :407 through `load_ticket_rev` :602 to new `src/store/rev_store.rs`.
- `src/store/ledger_read.rs` (587): move the paging helpers (:349 to end) to `src/store/ledger_page.rs`.
- Update `src/store/mod.rs` (:4–25). Check: gate G.

### FD4 — handoff and recall splits

- `src/store/handoff_store.rs` (666): move `load_latest_open_handoff_candidate_tx` :218,
  `select_latest_open_handoff_id_tx` :260, `count_open_handoffs_tx` :314, `latest_handoff_at_tx` :326,
  `load_latest_story_handoff_tx` :433 to new `src/store/handoff_select.rs`.
- `src/source/recall.rs` (653; 597 product): move `pack_global_recall_page` :435 and
  `filter_path_symbols` :480 to new private `src/source/recall_pack.rs`. Check: gate G.

### FD5 — transport splits

- `src/transport/cli.rs` (589): move `command_to_operation` :184, all `map_*_cmd` and
  `build_commit_op` :556 to new `src/transport/cli_map.rs`.
- `src/transport/cli_args.rs` (588): move the value enums (:36–:205) to new `src/transport/cli_values.rs`.
- Update `src/transport/mod.rs`. Check: gate G; both source files ≤ 450.

### FD6 — CLI shape: five verbs plus admin

- Contract: advertised top level = `brief`, `recall`, `remember`, `handoff`, `admin` (SF1 adds
  `ticket`). Every other `Command` variant gets `#[command(hide = true)]` and keeps working.
- New `src/transport/cli_admin.rs`: `rewrite_argv(Vec<OsString>) -> (Vec<OsString>, bool /*via_admin*/)`.
  Skip global flags (`--root V`, `--root=V`, `--budget|--max-tokens V`, `--budget-bytes|--max-bytes V`,
  `--read-only`). If the first positional is `admin`, remove it and set `via_admin`. If it is
  `handoff` followed by `save`, replace both with `handoff-save`.
- `engram admin` or `engram admin --help` prints a static admin list (`ADMIN_COMMANDS: &[(&str,&str)]`:
  boot, outline, memory-search, decay, ready, index, commit, rollback, history, diff, claim,
  heartbeat, release, claims, activity, inspect, init, status, check, backup, restore, migrate,
  revoke, request, mcp) and exits 0. `engram admin admin` → usage error, exit 2.
- `brief --story S --resume [--snapshot] [--as-of]` maps to `OperationV1::Resume`; `resume` stays hidden.
  `--resume` with `--markdown` → usage error.
- `recall --memories QUERY [--kind] [--limit]` maps to the `memory_search` op (same args as `memory-search`).
- `via_admin` is threaded into `run` (`src/transport/cli.rs:28`) for AW2; unused until then.
- Files: cli.rs, cli_args.rs, cli_admin.rs (new), cli_map.rs, mod.rs.
- Red test `v16_admin_alias_is_byte_identical` (tests/conformance_v16_foundation.rs): for `status`,
  `boot`, `outline --path src/lib.rs`, `claims`, compare stdout bytes of legacy vs `admin` form on
  one fixture. Also `brief --story S --resume` equals `resume --story S`.
- Amend: "v1.6 CLI: agent verbs brief, recall, remember, handoff, ticket; operator commands under
  `engram admin`; v1.0–1.5 spellings remain hidden aliases with identical output."
- Non-scope: no help-text rewrites of legacy commands. Stop if a legacy output byte changes.

### FD7 — contract types v1.6

- `EvidenceRef` (`src/contract/types.rs:432`) gains `first_line`/`last_line: Option<u32>`
  (`firstLine`, `lastLine`) and `span_hash: Option<String>` (`spanHash`, 64 lowercase hex), all
  `skip_serializing_if = "Option::is_none"`; keep `deny_unknown_fields`. Rules: both lines or none,
  `1 ≤ firstLine ≤ lastLine ≤ 1_000_000`, `spanHash` needs lines → `invalid_input`.
- `MemoryKind::DeadEnd` = `"dead_end"` (`:217`, `as_str`/`parse_str`); `kind_decay_params`
  (`src/core/heat.rs:280`) → `(14 * 1_440, 800)`; boot treats it as ordinary (not invariant).
- New `src/contract/types_v16.rs`: `MemoryOutcome {Used, Ignored, Contradicted}` (snake_case);
  `OutcomeCounts {used, ignored, contradicted: u32}` + `is_zero()`; `Predicate {kind (serde "type"):
  PredicateKind, path, symbol?, literal?}` with `symbol_exists|symbol_absent|path_exists|path_absent|
  literal_absent` (symbol required for symbol_*, literal 1–256 bytes for literal_absent, path checked
  like evidence paths); `HandoffTier {Rich, Auto}`; `SettingKey` + `Settings` with D5 defaults and
  ranges (`sessionWriteCap` 0–1000, `bootAgentRows` 0–50, `draftTtlDays` 1–365, enums otherwise).
- New `src/contract/requests_v16.rs` (home of every new arg struct): `SettingsSetArgs {requestId,
  key: SettingKey, value: String}` with `deny_unknown_fields`; value checked by `Settings::parse_value`.
- Files: types.rs, types_v16.rs, requests_v16.rs, fields.rs, core/heat.rs (+ contract/mod.rs).
- Red test (types_v16 unit): a 1.5 `EvidenceRef` JSON round-trips to identical bytes; `dead_end` parses.
- Amend: "v1.6 adds memory kind `dead_end` (half-life 14 d, initial 800) and optional evidence spans."

### FD8 — ledger migration v6 and preimages

- New `src/store/migrations_v6.rs` holds `LEDGER_V6_SQL`; `src/store/migrations.rs`: append it to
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
- `MemoryRevPreimage` (`src/core/ledger.rs:56`) gains `title: Option<String>`, `extra_evidence:
  Vec<EvidenceRef>`, `draft: bool`, `expires_at: Option<i64>`, `session: Option<String>`, `outcomes:
  OutcomeCounts`, `predicate: Option<Predicate>`. `hash_memory_rev` (:74) inserts `title`,
  `extraEvidence`, `draft:true`, `expiresAt`, `session`, `outcomes`, `predicate` only when non-default;
  evidence objects add `firstLine`/`lastLine`/`spanHash` only when `Some`.
- `StoredMemoryRev` and `insert_memory_rev`/`load_memory_rev` (`src/store/rev_store.rs` after FD3)
  read/write the columns; `preimage_from_stored` (`src/store/ledger_commit.rs:465`) copies them.
- Edge cases: NULL/`'[]'`/0 decode to defaults; `engram check` recomputes v5 rows unchanged.
- Update the downgrade blocks in `tests/conformance_v11.rs:460` and `tests/conformance_v12.rs:1016`
  (drop index, v6 columns, `settings`; asserts at v12 :1017–1018 become 6).
- Red test `v16_v5_to_v6_migrate_keeps_hashes` (conformance_v16_foundation.rs): init, write memories,
  downgrade to v5, `migrate --backup-dir`, then `check` passes and every rev hash is unchanged; plus
  unit golden: default-field preimage hash equals the existing 1.5 golden (:682).
- Amend: "Ledger schema v6 (migration 6, checksummed): optional memory_rev fields, handoffs.tier,
  settings. New preimage keys appear only when non-default; v1–v5 revision hashes are unchanged."
- Stop: any existing golden changes; product files > 5.

### FD9 — memory.put wire fields

- `ChangeOp::MemoryPut` (`src/contract/requests.rs`) gains optional `title` (≤160 bytes, no newline),
  `extraEvidence` (≤7 `EvidenceRef`), `draft` (bool), `expiresAt` (RFC 3339 UTC → seconds),
  `session` (≤128 bytes), `predicate` (`Predicate`). All `#[serde(default)]`.
- Validation (`src/contract/validate_ops.rs`): `dead_end` needs `expiresAt` or ≥ 1 evidence pointer;
  `predicate` only on `invariant`; `draft:true` with `pinned:true` → `invalid_input`; `expiresAt` must be
  after the request clock (checked in store at apply time with `as_of`).
- `memory_put_canonical` (`src/core/ledger_request.rs` after FD1) adds each key only when present, so
  1.5 request digests are unchanged. `apply_memory_put` (`src/store/ledger_commit.rs:408`) maps fields
  into the preimage. `cli_remember.rs` `generate_memory_id` gets prefix `DE` for dead_end.
- Files: requests.rs, validate_ops.rs, ledger_request.rs, ledger_commit.rs, cli_remember.rs.
- Red test `v16_memory_put_new_fields_roundtrip` + 1.5 commit digest golden unchanged.
- Amend: "memory.put accepts title, extraEvidence (≤ 7), draft, expiresAt, session and predicate."

### FD10 — cache format 5

- `CACHE_FORMAT_VERSION = 5` (`src/store/cache.rs:18`). DDL in `src/store/cache_rows.rs`:
  `symbols.path_parts TEXT NOT NULL DEFAULT ''`, `symbols.span_hash TEXT`, FTS
  `symbol_fts(name, parts, signature, path_parts)` (triggers updated), `cache_meta.full_index_at INTEGER`.
- `path_parts_text(rel_path)` in `src/core/ident.rs`: split on `/`, `.`, `_`, `-` and camel case via
  `split_identifier` (:7), lowercase, dedup, joined by space.
- New `src/source/span.rs`: `span_hash(bytes, first, last) -> String` = SHA-256 over
  `"engram.v1.span" || 0x00 || lines first..=last` (LF-normalised, trailing whitespace kept), hex.
  Computed in `build_cached_rows` (`src/source/discovery.rs:526`) and stored by
  `insert_file_symbols_tx` (`src/store/cache_ops.rs:286`) via `CachedSymbolRow` (`cache.rs:57`).
- `full_index_at` is DDL only here; FR4 sets and reads it.
- Files: cache.rs (const + one field), cache_rows.rs, ident.rs, span.rs (new), discovery.rs,
  cache_ops.rs: six small edits, accepted (span hashing and path parts share one row write).
- Edge: a format-4 cache is rebuilt by the existing format check; bm25 weights stay as today for
  name/parts/signature, `path_parts` weight 1.
- Red test `v16_cache_v5_path_parts_and_span_hash` (conformance_v16_retrieval.rs).
- Amend: "Cache format 5 adds path-part tokens, per-symbol span hashes and full_index_at."
