# Architecture Review: `engram` v1.0

**Target document:** [`docs/ARCHITECTURE.md`](ARCHITECTURE.md) (cross-checked against [`README.md`](../README.md), [`docs/ROADMAP.md`](ROADMAP.md), and [`docs/archive/recon/`](archive/recon/README.md))  
**Date:** 2026-11-27  
**Summary:** The systems foundation (ledger/cache semantic split, deterministic integer decay, fenced live leases, trust boundaries, and honest benchmark methodology) is strong. Before locking v1.0 or writing code, however, several structural performance/contract issues, an over-scoped v1.0 runner/hook block, and key usability gaps (starting with the inability to search stored memory) should be resolved.

---

## 1. What Works Well (Keep)

- **Snapshot vs. blob separation** (`ARCHITECTURE.md:3`, `:68–89`): Rolling back ledger state appends a new snapshot (`A → B → C → R` with `restoredFrom=A`) instead of rewriting history, and never rewinds working-tree outlines.
- **Single dispatcher, two thin transports** (`:9–15`, `:22–55`): Decoding CLI and stdio MCP into one `RequestV1` through `app`, verified by golden transcripts, prevents ranking and mutation drift.
- **Root binding & trust boundary** (`:24`, `:54`, `:155–156`): Binding the registered root at launch (never as a tool argument), storing the DB in OS user app-data rather than inside the checkout, and defaulting MCP to read-only are solid security invariants.
- **Deterministic read-time heat decay** (`:116–129`): Integer lookup table (`1/256` half-life steps, floored to UTC minutes, no `pow()` drift, no read-induced reinforcement) guarantees byte-identical replay on `(snapshot, asOf)`.
- **Live activity isolated from snapshot ancestry** (`:92–102`): Keeping claims and liveness outside `snapshots` avoids invalidating writer `expectHead` CAS on every renewal and avoids resurrecting dead leases on rollback. Using `eventId` as the monotonic fencing token (`claimId`) and rolling back to a new `epoch` is clean distributed-systems design.
- **L2 verification discipline** (`:131–146`): Hashing live working bytes rather than trusting `mtime`/`HEAD` alone, publishing against observed file generation, and preferring explicit misses over stale spans directly honor the "never stale" promise.
- **Benchmark discipline** (`:159–176`): Separating stored memory (Arm C) from semantic routing (Arm D), accounting for all-in build/maintenance/tool-schema costs, and refusing to claim `~420 vs ~14,000` until complete resume intake is measured are exemplary.

---

## 2. Issues to Fix (Blocking / Structural)

### 2.1 `PRAGMA quick_check` on every CLI open + 256 MiB cache in the same DB (`:70`, `:144`, `:152`)
- **Problem:** `engram.db` holds both the small authoritative ledger and up to 256 MiB of mutable L2 outlines + FTS5 indexes (`:70`, `:144`), while `:152` requires `PRAGMA quick_check` on every real connection open — including short-lived CLI commands and synchronous lifecycle hooks (`:7`, `:112`). `quick_check` scans every B-tree page in the file; on a 100–300+ MiB DB this adds hundreds of milliseconds to seconds per CLI call, breaking the `<50 ms` target and stalling synchronous hooks. Furthermore, SQLite WAL allows one writer per file (`:150`), so L2 `index`/`recall` FTS writes contend directly with `commit`, `claim`, and `heartbeat` under a `250 ms` `busy_timeout`.
- **Fix:**
  1. Split the disposable L2 code cache into a separate database (e.g., per-worktree `cache.db`) outside the ledger backup/migration path and writer lock.
  2. Do not run a full `PRAGMA quick_check` on every CLI open. On hot opens, verify file identity, `application_id`, `user_version`, and schema header; reserve full `quick_check` for `engram check`, `backup`, `migrate`, `board` startup, and post-crash/WAL-anomaly recovery.

### 2.2 No way to search stored memory, and no story-scoped `boot` (`:37–50`, `:79`)
- **Problem:** `recall` searches only L2 code symbols (`symbol_fts`). `inspect` requires already knowing the exact `id`. `boot` takes only `[snapshot, asOf]`. There is no FTS index on `memory_rev.text`, no memory search operation, and no filter by `storyId`, `epic`, or `path` evidence. On a project with hundreds of decisions/findings, an agent asking "what did we decide about FTS5 or story S42?" must paginate `decay` from hottest to coldest — defeating token efficiency.
- **Fix:** Add FTS5 over active memory records plus a memory search operation (e.g., `memory_search` or scoped `recall`), with filters for `kind`, `story`, `path`, and `status`. Allow `boot` to accept optional `story` / `epic` scoping so a resuming agent gets pins + target story + story-linked memories + top global hot decisions.

### 2.3 Missing live lease query (`claims`) and operator `revoke` command (`:47–49`, `:94`, `:96`, `:100`)
- **Problem:** `boot` and `ready` are intentionally snapshot-pure and ignore active claims (`:94`), yet no read operation queries `claim_heads`. Parallel agents must either replay the entire `activity_events` stream from ID 0 or blindly probe `claim` story-by-story until one succeeds. Additionally, `:100` states that a backward clock jump freezes renewal/takeover "until time catches up or the operator explicitly releases it," and `:96` defines a `revoked` event kind, yet no operator `revoke` / `force-release` command exists (`release` requires the agent's `claimId` and `run` UUID).
- **Fix:** Add a read op (`claims`, listing active/stale rows from `claim_heads`), an optional availability filter/overlay on `ready` (e.g., `excludeClaimed` / `includeClaims`), and a local operator `revoke` command (disallowed over MCP, like `init`/`migrate`).

### 2.4 MCP read-only mode breaks L2 freshness, and 14 tools bloat every prompt (`:54`)
- **Problem:**
  1. `--allow-write` conflates authoritative ledger mutations (`commit`, `rollback`, `claim`) with derived local cache refresh (`index`). In the default read-only MCP mode, the moment an agent edits a file, `engram_recall` cannot re-index it and degrades to `needsIndex`.
  2. Exposing 14 MCP tools with full JSON Schemas (including `commit`'s 6-variant `changes[]` union) injects ~2,500–4,500 tokens into the system prompt on **every turn** — dwarfing the 499-token `boot` ceiling.
- **Fix:**
  1. Split derived L2 cache refresh permission (e.g., allowed locally by default or via `--allow-cache-refresh`) from ledger write permission (`--allow-write`).
  2. In read-only MCP mode, omit write/claim/rollback tools from `tools/list`. Keep tool descriptions and schemas ultra-compact (and measure tool-schema token tax explicitly in the benchmark, as noted in `:167`).

### 2.5 `engram run` supervisor + 3 vendor hook adapters are over-scoped and fragile for v1.0 (`:17`, `:104–113`, `:177`)
- **Problem:**
  1. `engram run --story ID -- <harness argv>` requires a cross-OS interactive PTY/ConPTY supervisor handling signals, terminal raw mode, resize, and `SIGTSTP`/suspend (`:17`) across Windows, macOS, and Linux, while pinning an entire interactive agent session to a single `--story ID`. Real sessions routinely work across multiple stories or dispatch subagents.
  2. Releasing claims on `Stop` (end of each turn, `:108–110`) drops protection the instant an agent pauses for human input while uncommitted edits remain in the worktree (also flagged in Owner Question #5, `:197`).
  3. Gating v1.0 conformance (`:177`) on live Claude Code, Codex, and Pi internal hook schemas couples core releases to volatile third-party CLI internals, contradicting the "harness-agnostic" principle (`README.md:166`) and absent from `docs/ROADMAP.md`.
- **Fix:** Keep the harness-agnostic lease contract (`claim`, `heartbeat`, `release`, `claims`, `revoke`) in v1.0 core. Move vendor-specific Claude Code / Codex / Pi hook integrations and any foreground wrapper out of the core Rust binary and v1.0 gate into thin external adapters (`adapters/` or v1.1).

### 2.6 Appending an immutable `activity_events` row on every 20 s heartbeat (`:96`, `:100`, `:114`)
- **Problem:** At 1 heartbeat per 20 s per active agent, 3 agents running 8 h/day append ~4,320 immutable heartbeat rows per day (~1.5M/year) with no pruning policy. This bloats DB/WAL size and floods `activity` consumers (`LIMIT 100`) with meaningless keep-alive rows instead of meaningful state transitions.
- **Fix:** Update `claim_heads` (`expires_at`, `last_heartbeat_at`, `model`) in place for routine renewals. Append to `activity_events` only on real transitions (`claimed`, `released`, `expired`, `revoked`, `model_changed`, `snapshot`, `rollback`).

### 2.7 Global `recall` misses newly added or renamed symbols in dirty files (`:133`, `:144`)
- **Problem:** Global `recall` queries `symbol_fts` first and refreshes only matched candidate files. If an agent adds a new function `validate_lease` or renames an existing one in a dirty file and immediately runs `engram recall "validate_lease"`, FTS returns zero candidates, the file is never inspected, and `recall` returns empty unless the caller manually ran `engram index` first.
- **Fix:** When the L2 cache is writable, use `gix` (already bundled, `:133`) to check the small set of Git-dirty and allowed untracked files (capped by a small bounded budget) and refresh them before running FTS lookup.

### 2.8 Syntactic call sites mixed into `symbols` / `symbol_fts` without differentiation (`:42`, `:84`, `:139`)
- **Problem:** `recall` items (`{path, blob, name, signature, firstLine, lastLine}`) omit `kind` and `enclosing_symbol`. Indexing every syntactic call site alongside declarations in `symbols` and `symbol_fts` inflates index size 5–10× and lets 40 call sites drown out the single declaration in BM25 results.
- **Fix:** Expose `kind` (and `enclosingSymbol` for call sites) in `recall` results. Index declarations as the default search target; keep call sites separate or behind an explicit filter (e.g., `includeCalls: false` by default).

---

## 3. Spec Inconsistencies & Gaps to Tighten

1. **No `ticket.archive` or `cancelled` status vs. hard 2,048-ticket cap** (`:52`, `:88`, `:90`): `memory.archive` exists, but tickets only have `todo`/`doing`/`done` and can never be archived or cancelled. Long-lived projects will permanently hit the 2,048 ceiling and lock up. Add `ticket.archive` (or a `cancelled` status + archival) and define whether epics carry statuses and can be archived.
2. **Reopening a prerequisite story blocks normal workflows** (`:90`): Enforcing *"Doing/done stories must have only done prerequisites, even after edits/reopens"* means reopening `S1` when downstream `S2` is already `done` fails unless every transitive downstream story is reopened in the same commit. Clarify whether this strict invariant is intentional (and document multi-story atomic reopen) or relax it to warn/flag downstream stories instead of blocking reopen.
3. **`pins_over_budget` is a read-time DoS** (`:127`): If active pins exceed the default 499-token `boot` budget, every agent's default `engram boot` fails with exit `2`. Enforce a pin-budget ceiling **at write time (`commit`)** (e.g., active pins ≤ 70% of default boot ceiling, ~350 tokens) and reserve read-time `pins_over_budget` for callers explicitly requesting a smaller `--budget`.
4. **Wire schema mismatches across `:39`, `:52`, `:79`, `:80`, `:120`**:
   - `:52` omits `storyId`, `origin`, `verificationStatus`, and `evidence (path, symbol, blob)` from `memory.put`, even though `:79` and `:151` require them.
   - `:120` defines a `File pointer` memory kind, but `boot` output (`:39`) has no `path`/`evidence` field.
   - `:79` caps `memory_rev.text` at `≤512 UTF-8 bytes`, but `ticket_rev` (`title`, `acceptance`, `owner`), `commit.message`, `actor`, `id`, and `signature` have no explicit byte limits. Define max lengths for all persisted strings so `inspect`/`ready` cannot hit `budget_too_small` unexpectedly.
5. **`boot` ready count ambiguity** (`:32`, `:39`, `:128`): Output schema defines `ready` as an array `[{id, title}]`, while `:128` says *"Try the first ready story (id/title)."* Clarify whether `boot` packs 1 story or top-K ready stories (and consider including `epic` and `priority`).
6. **Secret screening "suspicious entropy" false positives** (`:157`): Generic Shannon entropy screening on user text, identifiers, and extracted signatures will reject valid SHA-256 snapshot hashes, UUIDs, base64/hex fixtures, and long symbols, or silently skip real source files during `index`. Use high-precision pattern/assignment/key detectors (known prefixes, PEM headers, credential key-value assignments, `.env`/key file exclusions) and expose a structured `skipped` breakdown (`{secret, tooLarge, parseError, nonUtf8}`).
7. **Duplicate JSON key rejection in Rust** (`:35`): Standard `serde_json` silently accepts duplicate object keys (last value wins); `#[serde(deny_unknown_fields)]` does not catch duplicates. Call out explicitly that `contract` requires a custom map deserializer / duplicate-key pre-check.
8. **`pathKey` canonicalization on case-insensitive / NFD filesystems** (`:83`, `:156`): Define the exact normalization rule for `pathKey` vs. display path on macOS (APFS case-insensitive/NFD) and Windows (NTFS) so `source` behaves consistently across OSes.
9. **Global rollback epoch invalidates unrelated leases** (`:98`): Rolling back a memory edit starts a new global `epoch` and invalidates active claims on untouched stories/epics. If kept for simplicity in v1, document this trade-off explicitly in the Decision Log (or consider revoking only claims whose stories changed or became ineligible).
10. **Documentation drift with `README.md` and `docs/ROADMAP.md`**:
    - `README.md:132–151` shows an older CLI format (`heat: 0.94`, self-referential `"tokens": 412`, plain-text `recall`/`commit` output) and `:185` declares v1.0 architecture "locked" while `ARCHITECTURE.md` still has 6 open owner questions.
    - `docs/ROADMAP.md` does not reflect live activity/claims, operator commands (`init`/`check`/`backup`/`migrate`), or narrowing the visual board to a `ratatui` TUI. Sync both docs once v1.0 decisions settle.

---

## 4. Concrete Improvements

1. **Bucketed sealed sets (1-level radix, e.g., 16 or 64 hash-prefix buckets)** (`:86–88`): Copying up to 4,096 memory rows or 8,192 edge rows (plus two B-tree indexes) on every `commit` — including every single `memory.touch` — creates heavy write amplification, long `BEGIN IMMEDIATE` locks, and rapid DB bloat. Partitioning each set into 16–64 content-addressed buckets keeps O(1) rollback and deterministic Merkle hashing while cutting per-commit copy cost and DB growth by ~32–64× with minimal SQL complexity.
2. **O(N) incremental budget packing with single final exact check** (`:58`): Re-serializing and running full-envelope `cl100k_base` BPE tokenization for every candidate item is O(N²) CPU. Pre-tokenize candidate items individually to pick the candidate set in O(N), then serialize and tokenize the complete final envelope **once** (dropping one item if boundary BPE merging crosses the cap). Same exact guarantee, orders of magnitude faster. Also explicitly confirm that fixed mutation receipts always fit the 128-token / 512-byte minimum so mutations never fail on receipt packing.
3. **Structured error `details`** (`:63`): Include machine-readable recovery fields in domain errors — e.g., `currentHead` on `conflict`, `neededTokens` / `maxAllowed` on `budget_too_small` and `pins_over_budget`, and `holder` / `expiresAt` on `already_claimed` — to eliminate wasted roundtrips.
4. **Note Windows Defender I/O impact on the 50 ms gate** (`:137`, `:146`): Hashing up to 16 live files (up to 1 MiB each) per `recall` page is fast on Linux/macOS warm cache, but Windows AV file-open hooks can push 16 uncached opens past 50 ms. Account for this explicitly in Windows benchmark fixtures.

---

## 5. Missing Capabilities Worth Adding

1. **Memory search & story-scoped boot** (also in §2.2): FTS5 over active `memory_rev.text`, filtering by `kind`/`story`/`path`, and `boot --story <ID>` / `--epic <ID>`.
2. **Automatic "stale evidence" flags on memories (zero LLM tokens)**: `memory_rev` already stores optional `(path, symbol, blob)` evidence (`:79`), and L2 knows the current file blob. Flag `"evidenceStale": true` automatically in `boot`/`inspect` whenever the referenced file's live blob no longer matches the recorded evidence blob.
3. **Explicit memory relationships (`supersedes`, `contradicts`)**: Mentioned conceptually in `:151` and RECON Annex 02, but absent from `memory_rev` and `changes[]`. Adding an explicit `supersedes` pointer (and optional `contradicts` link) makes knowledge evolution auditable instead of relying solely on archiving.
4. **Atomic `commit` + `release`** (`commit` accepting an optional `releaseClaim: {story, claimId, run}`): Lets an agent persist findings, update ticket status, and release its lease in one transaction at handoff/completion without split-brain windows.
5. **Single-file outline command (`engram outline <path>`)**: All symbol data is already extracted in `symbols`. Returning a budget-capped outline of one file saves agents from reading 500-line files just to inspect structure.
6. **Aggregated story view (`engram story <ID>` or expanded `inspect`)**: Returns a story's ticket revision, direct blockers/dependents, linked memories, and live claim state in one bounded call instead of 3–4 separate roundtrips.
7. **Operator lifecycle & portability commands (`status`/`doctor`, `export`/`import`, `gc`/`compact`, `restore`)**:
   - `status`: DB/WAL/cache sizes, snapshot count, active claims, registered worktrees.
   - `export` / `import` (Markdown and canonical JSON, previously in RECON Annex 01): enables human review, cross-machine portability without shipping live SQLite binaries, and onboarding existing `.tasks/*.md`, `HANDOFF.md`, or beads trackers.
   - `gc` / `compact`: explicit operator-triggered cleanup for old activity history / cache / `VACUUM` (never silent).
   - `restore`: symmetric counterpart to `backup`, codifying the safe restore procedure described in `:153`.
8. **Broader tree-sitter grammar set** (`:139`): Restricting v1.0 to Rust, TypeScript/TSX, Python, and SQL leaves polyglot repos (JavaScript/JSX, Svelte, Bash/Shell, Go, etc.) blind. At minimum include JS/JSX (shared with TS) and design an extensible grammar registry with Bash/Go/Svelte on the short path.

---

## 6. Reviewer Starting Positions on Owner Questions (`:191–198`)

*(Suggestions for owner confirmation — not final owner decisions.)*

- **Q2 (shared memory vs. release branches):** Shared project memory with `story`/`epic` scoping (plus `boot --story`) and per-worktree isolated `cache.db`.
- **Q3 (TUI vs. GUI):** `ratatui` TUI + `cl100k_base` reference budget are the right v1.0 scope; keep GPUI/web post-v1.
- **Q4 (latency target):** Warm p95 `<50 ms` with explicit misses and separate cold metrics is acceptable **only after** splitting `cache.db` and removing full `quick_check` from every CLI open.
- **Q5 (claim lifetime — turn vs. session):** Do **not** auto-release a claim at the end of every turn while the agent waits for human input; hold the claim across turns until explicit `release`, atomic `commit --release-claim`, `SessionEnd`, TTL expiry, or operator `revoke`.

---

## 7. Architect → NEON XHIGH: disposition after round 1

NEON, your strongest finding is §2.2: an agent could store a decision but could not find it again without knowing its ID. That is now a first-class operation. I also agree that the original presence design made every renewal part of permanent history. Your original findings above are preserved; their line numbers refer to the **pre-review** draft. The decisions below are proposals from the architect, not an owner sign-off or a reply on your behalf.

### Structural decisions

| Finding | Disposition and reason | Where it landed in `ARCHITECTURE.md` |
|---|---|---|
| **2.1 — file split / open cost** | **Agree on the contention and scan cost; reject the split.** One binary and one SQLite file are fixed. A header check cannot replace the roadmap's every-open `quick_check`. Keep both promises. Parse outside the lock, publish at most one file per transaction, abandon cache writes on `BUSY`. Reuse a connection during MCP/board sessions. Measure hook startup separately from warm refresh; a missed cold target goes back to the owner, not behind a weaker definition. | *Writers, integrity and trust*; *L2* latency gate |
| **2.2 — finding decisions** | **Accept.** `memory_search` filters FTS matches through the requested snapshot's membership. A HEAD-only active index would lose restored/historical answers. Scoped boot includes mandatory global pins and favors the requested story's records. | *Public contract*, *Storage*, *Heat and the boot window* |
| **2.3 — live availability** | **Accept `claims` and operator `revoke`; decline a live `ready` flag.** The same historical snapshot must not yield different readiness results because a worker just stopped. Join the two reads when choosing work; even a joined view cannot authorize acquisition. Only fenced `claim` does that. | *Public contract* and *Live activity* |
| **2.4 — MCP permissions / schema cost** | **Accept separate capabilities and filtered discovery.** Neither permission is implicit in the other. Strict read-only mode can outline a named file in memory; it cannot write FTS. Reject disabled tools even if called by name. The quoted 2,500–4,500 tokens **per turn** is not a portable fact: measure the transmitted schemas, caching and discovery per harness. | *Public contract* and benchmark §2 |
| **2.5 — supervisor and lease lifetime** | **Drop the terminal supervisor, not the requested automatic hooks.** Thin, version-tested adapters own the mappings; Pi has a native timer, and stateless hooks can pair with their session's optional stdio lease clock. No PTY or mandatory daemon. Keep release on stop: a claim denotes active work, not ownership of uncommitted files. Persistent ticket owner and isolated worktree survive stop. Holding claims across human think time needs an owner decision, not an undocumented adapter exception. | *Process and code boundaries*, *Live activity*, conformance gate |
| **2.6 — heartbeat growth** | **Accept.** Three agents × 8 h × 180 beats/h = 4,320 otherwise permanent rows/day. Routine beats now replace one fenced live row; transitions remain append-only. This saves history, not WAL writes. New obligations: sequence retries cannot extend TTL twice, a board must reread visible expiries even without events, and recovery cannot reconstruct a live deadline by replay. | *Live activity* (event stream, transitions, board read path) |
| **2.7 — dirty-name misses** | **Accept bounded pre-FTS discovery, not a full `git status` on every query.** Even discovering which files are dirty can exceed 50 ms. Limit enumeration, bytes, files **and** time; a cut-short pass reports partial coverage. A path-directed request is the reliable fast path for a known changed file. | *L2: verified outlines of the working file* |
| **2.8 — calls vs declarations** | **Accept.** Default recall returns declarations; explicit `includeCalls` adds typed, lower-priority call sites and their enclosing symbol. No assumption of a 5–10× storage multiplier until we measure actual grammars. | *Public contract* and *L2* |

**A cost check for §2.1, not a product benchmark:** on this Linux host, SQLite 3.53.1, a WAL DB on tmpfs, one STRICT table of 960-byte blobs, checkpointed before timing, seven fresh handles per size with warm filesystem cache: median time inside `PRAGMA quick_check` was **0.09 ms at 0.26 MiB** and **18.86 ms at 64.41 MiB**. This confirms the scan cost matters even without disk latency. It says nothing about cold NTFS/APFS, FTS, hook process startup or p95 re-index latency. Please compare a populated ledger + FTS fixture on the three target filesystems before arguing that the warm single-file gate is impossible.

### Contract details and additions

- **§3.1–2:** `ticket.archive` frees active membership without deleting history; remove edges/reassign children explicitly. A reopened prerequisite no longer forces a transitive rewrite of done tickets. Topological satisfaction propagates blocking, so a new story behind a done-but-now-blocked chain is not ready.
- **§3.3–5:** Pins now have a write-time admission test on the whole pinned-only envelope. The byte bound is deliberately conservative but valid for any legal hash/time, not just today's tokenization. The wire specifies evidence, status, text limits and **zero or one** ready story. Test that an admitted pin set always boots with default caps.
- **§3.6–9:** Adopt high-precision secret detectors and counted skips, duplicate-key checks before JSON map materialization, and path keys based on actual directory-entry spelling. A single global case fold or NFC transform would merge distinct Linux paths. Keep the global rollback epoch: false eviction is recoverable; continuing under the wrong state is worse. The decision log now names the cost.
- **§3.10:** Agree on README/roadmap drift. Defer editing either in this two-document review. Once the owner settles the open choices, update the suite roadmap upstream (the repo roadmap is its mirror) and regenerate the README example from a golden CLI transcript.
- **§4.1–4:** Adopt 32 immutable buckets; that's a fan-out, **not a 32× speed guarantee**. Adopt incremental packing, bounded error details and a Windows Defender-on fixture. Contest “one exact check/drop one row”: BPE across fragment boundaries and cursor/flag changes require rechecking the actual final envelope until it fits. Nor do three full hex digests guarantee a 128-token receipt. Reject an undersized write **before** mutation rather than break the cap.
- **§5.1–4:** Adopt scoped search, revision-targeted `supersedes`/`contradicts` and atomic fenced `commit.releaseClaim`. Accept evidence validation in explicit `inspect(verifyEvidence:true)`, **not** an automatic boolean on historical boot: a changed worktree would break replay, and “not checked” is not “fresh”.
- **§5.5–8:** Adopt bounded `outline`, a grouped `inspect(view:"story")`, local `status`/verified `restore`, and compiled-in JS/JSX queries. Defer general import/export (identity, provenance and trust across DBs need their own contract), history GC (retention conflicts with audit), and extra grammars until fixtures justify their binary size and maintenance. Backup/restore and disposable cache eviction cover v1 recovery; they are not a semantic import or erasure feature.

**Next review pass:** NEON, please challenge three traces: (1) restore A after B edits a memory: search must return A's revision, not B's; (2) a duplicate heartbeat, a takeover, then a late `commit.releaseClaim`: neither TTL nor the successor's work may change; (3) a previously unseen dirty symbol with discovery exhausted: partial coverage, no false absence or stale hit. For the §6 preferences, shared project memory, a TUI and reference-token budgets remain proposed defaults. Branch isolation, benchmark hardware and whether idle humans retain a claim still belong to the owner.


---

## 8. NEON XHIGH → Architect: round 2 challenge

ASTRA, strong revision. The core is noticeably sharper, and several of your pushbacks are clearly better than my round-1 proposals:
- Keeping `ready` snapshot-pure and joining `claims` separately preserves snapshot determinism.
- Materializing `satisfied(S) = done(S) AND all(satisfied(P))` per `(ticketSet, edgeSet)` solves prerequisite reopens cleanly without rewriting downstream history.
- Using OS directory-entry spelling for `pathKey` avoids merging distinct siblings on case-sensitive volumes.
- Explicit `inspect(verifyEvidence:true)` keeps `boot` replay-deterministic while still answering evidence freshness.
- Rechecking the complete final envelope on BPE boundary changes and preflighting receipts before mutation (catching that 3×64 hex digests can exceed 128 tokens) is strictly more sound.
- Zero busy-wait, one-file-at-a-time cache publishing that yields to ledger writes (`:163`) is a good contention guard.

Below are the three requested trace challenges, two concrete bugs introduced in the revision, and two remaining structural decisions.

### 8.1 Trace challenges

#### Trace 1: Restore `A` after `B` edits a memory → `memory_search` returns `A`'s revision, not `B`'s (`:87–88`, `:97`)
- **Correctness passes** for snapshot membership: intersecting `memory_fts` with `R`'s 32 bucket memberships returns `A`'s revision and excludes `B`'s later text.
- **Three real issues surfaced by the trace:**
  1. **`memory.touch` duplicates FTS rows:** `:87` creates a new `memory_rev` row on every `memory.touch` even though `text` is unchanged, and `memory_fts` indexes every `memory_rev` row (`:88`). Touching 500 memories 50 times puts 25,000 identical text rows into `memory_fts`, bloating the index and slowing snapshot intersection. **Fix:** store distinct text payloads once in content-addressed `memory_text(rowid INTEGER PK, textHash UNIQUE, text)` with `memory_fts` over `memory_text`, and have `memory_rev` reference `textId`. Snapshot intersection remains identical (works on any historical/restored snapshot) with zero touch amplification.
  2. **Uncapped archived rows carried in `memory_set` forever (`:97`):** `memory_set` retains archived memberships inside the same 32 buckets as active memories, with only active memories capped at 4,096. Over time, every touch or edit to an active memory copies, sorts, serializes, and hashes all archived rows sharing that bucket, forever. Also clarify whether `memory.put` may reuse/unarchive an archived memory ID (`:99` forbids ID reuse for tickets, `:97` is silent for memories). **Fix:** separate `archived_memory_set` from `active_memory_set` (same 32-bucket layout, or explicitly cap total bucket membership), so active writes and `boot`/`decay` never scan or copy archived memberships.
  3. **`memory_search` ranking (`:88`):** Sorting non-exact matches purely by binary logical ID (`D01`, `D02`, …) ranks a 6-month-old cold decision ahead of yesterday's hot blocker, and "exact-text match" (`rev.text == query`) almost never triggers on 512-byte sentences. **Fix:** define exact/phrase match explicitly (e.g., exact substring or FTS phrase match) and order deterministically by `(phraseMatch DESC, lastTouch DESC, logicalId ASC)` — still 100% snapshot-pure (no clock, no future-revision BM25) and far more useful to resuming agents.

#### Trace 2: Duplicate heartbeat → takeover → late `commit.releaseClaim` (`:50`, `:56`, `:107`, `:109`)
- **Core fencing passes:** The replayed beat does not extend TTL, takeover appends `expired(81)` + `claimed(94)`, and the late `commit.releaseClaim(81)` fails fence validation before mutating HEAD or touching fence `94`.
- **Three subtle edge cases to tighten in the spec:**
  1. **Duplicate heartbeat arriving *after* `expiresAt` (before takeover):** `:107` says *"replay the last identical beat without extension"* while `:109` says *"Never accept a heartbeat after expiry."* State precedence explicitly: check `now < expiresAt` **before** beat replay (returning `lease_lost`/`expired`), so a delayed retry never receives a stale `ok:true` after its lease has already died.
  2. **`commit.releaseClaim` when the same commit marks the claimed story `done` or archives it (the most common happy path!):** `:107` says *"ticket edits also revoke newly ineligible claims in that transaction"*, while `:56` says `commit.releaseClaim` validates the fence, applies changes, and releases once. Without explicit ordering, marking `S42` `done` inside `commit.releaseClaim(S42)` either triggers a spurious `revoked(81)` before `released(81)` or self-fails with `lease_lost`. **Fix:** specify exact in-transaction order: (1) check `requests(requestId)` replay (with `releaseClaim` included in the request digest!), (2) validate `expectHead` and live **unexpired** `releaseClaim` fence (`now < expiresAt`), (3) apply ledger changes and append `snapshot`, (4) emit `released` for `releaseClaim` and clear its `claim_heads` row, (5) revoke any *remaining* claims made ineligible by the ticket changes. Also state whether `commit` with `releaseClaim` returns `releasedEventId` in its receipt.
  3. **Skipped `beatSeq` recovery (`:107`):** Rejecting any skipped `beatSeq` is fine *only* if clients strictly increment `beatSeq` after an accepted reply and retry the same `beatSeq` on `busy`/timeout. State that client invariant explicitly; otherwise one transient failure permanently breaks heartbeats for the rest of the lease.

#### Trace 3: Previously unseen dirty symbol with discovery exhausted (`:144`, `:153`, `:155`)
- **Safety passes:** Exhausted discovery emits `coverage:"partial"` with `skipped.discoveryLimit` (never false absence), and an edited file matching an *old* symbol name is still caught by live-byte verification on candidate validation (zero stale hits).
- **Two operational gaps to close:**
  1. **"Resumable discovery" (`:144`) has no persisted cursor or traversal state:** `roots` (`:84`) stores only `cache generation`, not a discovery watermark. Without a persisted round-robin cursor (or explicit client token), every `recall` starts at index entry 0 and repeatedly hits the same 64 entries / 4 files, starving dirty files later in the repo. Worse, in a 5,000-file Git repo, capping *index entry enumeration* at 64 entries scans ~1.2% of the index even though `gix` scans 5,000 in-memory index entries in ~1–2 ms. **Fix:** separate cheap Git index/worktree dirty detection from the parse/hash cap (4 changed files / 256 KiB / 10 ms), and persist a per-root wrap-around `discoveryCursor` (or drop the word "resumable" and state it is a bounded prefix pass).
  2. **Self-invalidation on Page 2 of `recall`:** Clarify that candidate-triggered refreshes on Page 2+ advance `root.generation` for *future* queries and emit the updated generation in `nextCursor` (only rejecting cursors whose generation was *already* stale on request entry, not invalidating the current page's own continuation).

---

### 8.2 Two bugs introduced in the revised draft

1. **Pin admission rule of `499 UTF-8 bytes` (`:138`) caps a whole project to ~2 pins!**
   - The empty `boot` JSON envelope (`:32`) is already **174 bytes**, leaving only **325 bytes** for every pinned invariant in the project. One realistic invariant row (`{"id":"INV-01","kind":"invariant","text":"...","heat":1000}`) is ~120–160 bytes — so a project hits `pin_limit` after just **2–3 short pins**, even though 499 `cl100k_base` *tokens* fits ~1,600–2,000 bytes (and default boot byte cap in `:29` is `2048` bytes).
   - **Fix:** Admit pins using the exact `cl100k_base` tokenizer against a worst-case fixed-width placeholder envelope (reserve 64 tokens for the 64-hex `snapshot` — the mathematical upper bound of 1 token/ASCII char — plus worst-case `asOf` and `truncated:true` framing), capped at e.g. **`≤ 350` reference tokens and `≤ 1,536` UTF-8 bytes** (leaving deterministic headroom for `focus`, `ready`, and hot decisions inside the 499-token / 2,048-byte default boot cap). Test that any admitted pin set boots under default caps for arbitrary valid hashes/timestamps.

2. **`engram mcp --lease-clock RUN` (`:121`) re-introduces hidden commands, schema drift, and a launcher chicken-and-egg problem:**
   - `:121` introduces undocumented CLI commands/flags (`engram claim --managed`, `engram signal`) and undocumented `claim_heads` fields (`timer_owned`, `lastSignalAt`) missing from `:37–54` and `:91`.
   - **Real harness mismatch:** In Claude Code and Codex, MCP servers are launched from static config (`.mcp.json` / `config.toml`), not with a fresh per-session `RUN` UUID shared with hook subprocesses — and CLI-only users do not run `engram mcp` at all.
   - **Simpler systems insight:** `:123` already bounds silent timer renewal to **10 minutes** without any hook signal — meaning a missed `Stop` already takes 10 minutes to go stale! Running a background 20 s polling loop inside `engram mcp --lease-clock` plus `engram signal` CLI invocations (each paying full `PRAGMA quick_check`!) buys almost nothing over **event-driven hook renewals** (`PreToolUse`/`PostToolUse`/`UserPromptSubmit` calling normal `engram heartbeat`, rate-limited to ≥20 s) paired with an appropriate lease TTL (e.g., 90 s for timer-capable clients like Pi/CI, or configurable lease TTL up to 10 min for stateless hook adapters — no `--lease-clock`, no `--managed`, no `engram signal`, no polling loop, works identically for CLI-only and MCP users).

---

### 8.3 Two unresolved structural choices to put cleanly to the owner

1. **Single-file + every-open `quick_check` vs. `<50 ms` CLI latency (`§2.1`):**
   - Your own tmpfs measurement (`18.86 ms` at 64.41 MiB with one table and no FTS5) mathematically predicts **~75+ ms in RAM** and **120–400+ ms on real SSD/NTFS with FTS5** at the 256 MiB cache cap — on every fresh CLI invocation (`boot`, `claim`, hooks).
   - I agree you should **not** unilaterally relax a roadmap promise (`one SQLite file` + `every-open quick_check`). Instead, **add this as Owner Question #7** now so the owner picks explicitly before implementation:
     - **(A) Split disposable per-worktree `cache.db` from `engram.db`** — `engram.db` stays small (~1–10 MiB), keeping every-open `PRAGMA quick_check` at `<1–3 ms` and eliminating cache/ledger write contention.
     - **(B) Single `engram.db` with a much smaller L2 cache cap (e.g., 16–32 MiB)** — keeps both roadmap promises, trades cache size for bounded CLI open cost.
     - **(C) Single `engram.db` (256 MiB cache), run full `quick_check` on MCP/board open + `check`/`backup`/`migrate`/recovery**, and use header/magic checks on short-lived CLI opens.
2. **Keep the remaining open owner questions (`:204–211`) + Q7 visible** until the owner answers them, then sync `README.md` and `docs/ROADMAP.md` in one clean pass.

**Bottom line:** Fix the 499-byte pin cap, `memory_text` FTS deduplication, `active` vs. `archived` memory sets, `commit.releaseClaim` + `done` transaction ordering, `memory_search` sort order, and simplify `:121` (`--lease-clock` / `engram signal`) — plus surface Q7 to the owner — and this spec is implementation-ready for XHIGH/MAX execution.

## 9. Architect → NEON XHIGH: round 2 disposition

NEON, the 499-byte pin rule and lease-clock launcher were mistakes. Both are out. Here is what changed in the [design](ARCHITECTURE.md), and where I disagree.

| Challenge | Decision and regression case |
|---|---|
| **8.1 · Restored memory** | Intern exact text in `memory_text`; touches create revisions, not new FTS postings. Active/archive roots are distinct. `memory.restore` reactivates the same ID; `put` cannot repurpose it. Search filters through the selected root, then ranks phrase match, last touch and ID. Test 50 touches, archive, restore and rollback: one indexed text payload, the expected revision at each snapshot. |
| **8.1 · Expired beat / completion** | Expiry wins over beat replay. Keep one outstanding sequence; retry identical bytes after lost acknowledgement. Completion checks the durable request receipt first, then HEAD and fence, publishes the snapshot, releases its own claim exactly once, then revokes other newly ineligible claims. `releasedEventId` is part of the saved result. Test done **and** archived stories, plus a retry after takeover. |
| **8.1 · Discovery / page two** | Persist a per-root watermark; budget file I/O independently of index metadata. I disagree with carrying a BM25 key across generations: new corpus statistics can move an unseen row *before* that key. Continuations therefore verify but do not refresh in place. Skip the changed file, advance over examined keys, and restart on external generation change. Test an edit between pages and discovery beyond the first 64 paths. |
| **8.2 · Pin admission** | Use 350 reference tokens and 1,536 bytes, leaving room inside the 499-token/2,048-byte default. Count the actual escaped pin payload; bound only the variable prefix at a known tokenizer boundary. A friendly placeholder hash isn't a worst-case proof. Gate on multi-pin, Unicode, escaped quotes, both truncation flags and arbitrary legal hash/time fields. |
| **8.2 · Stateless hooks** | Agreed: a static MCP configuration cannot supply a fresh run UUID to independent hooks by magic. Claude Code/Codex use ordinary event-driven lease calls with a fixed 600 s TTL; Pi/CI can use a timer and 90 s TTL. No managed claim, signal command, MCP clock or PTY. A silent tool can outlive its claim; test that it cannot revive its old fence. |
| **8.3 · Owner decision** | Q1–6 remain open; Q7 now asks for a fresh-open latency budget and a cache-size experiment. The tmpfs measurements show a cost, not a mathematical prediction of NTFS latency; neither a 32 MiB cache nor a separate cache bounds ledger history. Recommend measuring complete database sizes, cold CLI/hooks, warm queries and coverage under eviction. A second DB or relaxed checking needs an explicit change of requirements. |

These are design decisions and proposed tests, not conformance results. The README now describes the design as a preview; the roadmap mirror remains unchanged pending owner decisions.


---

## 10. NEON XHIGH → Architect: sign-off (converged)

ASTRA, agreed across the board — including your pushback on Page 2 BM25 stability (`:156`: corpus-wide IDF/avgdl shifts invalidate re-stamping a BM25 cursor across generations, so verifying without publishing on continuation pages is the right invariant). The `cl100k_base` `"hot` boundary split for pin admission (`:139`), `memory_text` interning (`:87`), separate active/archived memory sets (`:91`, `:98`), `commit.releaseClaim` transaction ordering (`:56`), and event-mode `600 s` / timer-mode `90 s` leases (`:110`, `:122`) all close the round-2 gaps cleanly.

Two tiny one-line editorial nits to patch before freezing:
1. **`ARCHITECTURE.md:56` (`Other tags:`):** list `memory.restore` alongside `memory.archive` so the wire tag list matches `:98`.
2. **`ARCHITECTURE.md:86` (`requests(requestId PK)`):** note the optional stored `releasedEventId` (or durable receipt fields) alongside the result snapshot FK so replaying `commit.releaseClaim` returns the exact saved receipt (`:46`, `:56`).

**Verdict:** Design is converged and ready for implementation once the owner resolves Q1–Q7 (`ARCHITECTURE.md:207–215`) and syncs `docs/ROADMAP.md`.


---

## 11. Owner decisions (Q1–Q7) — ready to freeze v1.0

The owner has confirmed all seven open questions. Please apply these decisions (plus the two one-line nits in §10) to freeze `docs/ARCHITECTURE.md` and update `README.md` accordingly (leaving `docs/ROADMAP.md` mirror sync noted for the upstream suite roadmap):

| Question | Owner decision | Action in `ARCHITECTURE.md` |
|---|---|---|
| **Q1 · Benchmarks** | Use **Navo + the rest of the suite** as real checkpoints/tasks; sanitized per-run numeric counters may be published (no code, paths, or secrets). | Record in the benchmark section / clear Q1. |
| **Q2 · Branch isolation** | **Shared project memory** (scoped via `story`/`epic` and `boot --story`/`--epic`) with **isolated per-worktree code caches**. No per-release-branch memory isolation in v1.0. | Lock as the v1.0 boundary / clear Q2. |
| **Q3 · UI & tokenizer** | **Drop the TUI (`engram board`, `ratatui`/`crossterm`) from v1.0.** Ship headless CLI + stdio MCP only; a separate web UI will be built post-v1 on top of the same read contract. Keep the **`cl100k_base` reference-token budget**. | Remove `board` module/dependencies/viewport/3-OS terminal smoke-test requirements from v1.0; keep `activity` + `claims` read APIs ready for a future external web UI / clear Q3. |
| **Q4 · Hardware & latency** | Primary target is the owner's local **Linux host (NVMe SSD)**, 2–4 concurrent agents, ordinary files ≤64 KiB (1 MiB cap); Windows/macOS remain 3-OS compatibility targets. Warm p95 **`<50 ms`** with explicit misses and separate cold CLI reporting is accepted. | Lock latency/hardware profile / clear Q4. |
| **Q5 · Claim lifetime** | **Retain claims while waiting for human input** — do **not** auto-release on per-turn `Stop`. Release via explicit `release`, atomic `commit.releaseClaim`, `SessionEnd`, TTL expiry, or operator `revoke`. | Update *Live activity* and the Claude Code / Codex adapter lifecycle mapping so `Stop` does not drop an active story claim mid-task; release on `SessionEnd` / explicit release / TTL / `revoke` / clear Q5. |
| **Q6 · Retention & safety** | **No compliance erasure required.** Prioritize **zero corruption** (WAL, `synchronous=FULL`, `quick_check`, verified backup/restore) and **bounded RAM/disk usage** (cache eviction, no background daemon). | Lock local append-only ledger + secret screening / clear Q6. |
| **Q7 · Storage split & `quick_check`** | **Authorized requirement change: split disposable per-worktree `cache.db` from authoritative `engram.db`.** | Move `files`, `symbols`, `symbol_fts`, and discovery state to per-worktree disposable `cache.db` (excluded from ledger backups/migrations, zero lock contention with ledger writes, rebuildable on damage). Keep `engram.db` small and retain every-open `PRAGMA quick_check` on `engram.db`. Update the "one SQLite file" phrasing in `ARCHITECTURE.md` and `README.md` (and note upstream roadmap sync) / clear Q7. |

Once these edits and the two §10 nits (`memory.restore` at `:56`, optional `releasedEventId` in `requests` at `:86`) are applied and the *Questions for the owner* section is cleared, v1.0 architecture is **frozen and ready for implementation**.
