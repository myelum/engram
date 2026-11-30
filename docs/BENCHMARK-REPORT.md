# Engram v1.0 — Verification, Benchmark & Battle-Test Report

**Date:** 2026-11-28 (Europe/Bucharest)  
**Target:** `engram 1.0.0` (spec: [ARCHITECTURE.md](ARCHITECTURE.md))  
**Testbed:** 40-crate Rust workspace (`navo` / `sidewise`, 4,514 eligible source files, isolated linked worktree and disposable `ENGRAM_DATA_DIR`)

---

## Executive Verdict: Is Engram Worth It?

**Conditionally YES — worth using for multi-session, multi-agent, and long-horizon repositories; NOT worth the ceremony for one-off single-session edits.**

| Scenario | Verdict | Why (measured) |
| --- | --- | --- |
| **Fresh session with no handoff** (cold resume on large repo) | **Strong YES** | Direct CLI saves **9.2× total prompt tokens** (25.1k vs 230.6k), **9.8× uncached input tokens** (2.9k vs 28.7k), **5.0× tool calls** (6 vs 30), **3.8× wall time** (12.4s vs 47.3s), and raises exact-answer pass rate (`7/9` vs `5/9`, eliminating 90s exploration timeouts). |
| **Fresh session with a curated ~320-token handoff note** | **NO on tokens alone; YES on durability** | A fresh manual handoff is **1.7× cheaper and faster** (14.8k vs 25.1k prompt tokens; 7.3s vs 12.4s) for single-turn read tasks. Engram's real edge over prose handoffs is **machine-checked freshness** (`sha1`/`sha256` evidence verification), **automatic ticket DAG unlocking**, and **zero drift over days/weeks**. |
| **Multi-agent orchestration** (scout + coder + reviewer across harnesses) | **Strong YES** | Fenced leases (`claim`/`heartbeat`/`release` + atomic `commit` revocation), CAS `expectHead` concurrency, deterministic `ready` unlocking, and verified L2 spans (`p95 = 5.36 ms` warm) coordinate heterogeneous harnesses (Pi, Claude Code, Codex, Antigravity) without prose sync errors. |
| **Quick one-shot task or small repo (<20 files)** | **NO** | `rg` + direct file reads are faster and zero-ceremony. |

**Transport guidance:** Prefer **direct CLI (`engram ...`) by default** (`0` tool-schema token overhead). Enable **read-only stdio MCP** only for long interactive sessions making >10 verified `recall`/`outline` calls, where amortized warm latency (~4.4 ms vs ~30 ms cold CLI) outweighs the ~1.4k–2.2k token `tools/list` schema cost.

---

## 1. Multi-Model Independent Cross-Reviews

Four independent audits across three distinct model families were run against the implementation and [ARCHITECTURE.md](ARCHITECTURE.md):

| Round | Reviewer | P0 | P1 | P2 | Outcome |
| --- | --- | ---: | ---: | ---: | --- |
| 1 | Astra 6.2 XHigh (`openai-codex` via Pi) | 8 | 19 | 7 | All fixed and covered by conformance tests |
| 2 | Sol 6.2 XHigh (`openai-codex` via Pi) | 3 | 13 | 5 | All fixed and covered by conformance tests |
| 3 | Astra 6.2 XHigh (Round 2 sweep) | 0 | 7 | 4 | Verified Round 1 + fixed remaining edge cases |
| 4 | Gemini 4 Carbon High (`agy`) | **0** | 5 | 3 | All 5 P1 + 3 P2 fixed and regression-tested in Round 3 |

*Transparency note:* Opus 5.5 High was unavailable during the overnight window due to external account/provider quota limits (weekly CLI limit until Nov 30 and third-party API 429 cooldown). Sol 6.2 XHigh was substituted so four independent reviews across three model families still ran to completion.

---

## 2. Quantitative Monorepo Benchmarks (40-Crate Rust Workspace)

All measurements used the release binary (`cargo build --release`) against an isolated worktree of the 40-crate monorepo with no network access.

### 2.1 Initialization, Full Index & Disk Footprint

| Metric | Measured Value |
| --- | --- |
| `engram init` | **29.77 ms** |
| Full paged `engram index` (71 pages × 64 files) | **31.10 s** (`4,514` checked, `4,510` indexed, `4` `parseError` skipped) |
| Authoritative `engram.db` size (post-init) | **244 KiB** (`249,856 B`, WAL `0 B`) |
| Disposable `cache.db` size (4,510 files) | **193.1 MiB** (`202,457,088 B`, WAL `0 B`) |
| Indexed symbols in `cache.db` | **382,959** total (`72,925` declarations; **`310,034` (81.0%) syntactic call sites**) |
| Disk amplification (`cache.db` / logical payload) | **5.8×** (`193.1 MiB` on disk vs `34.6 MiB` logical payload — primary v1.1 optimization target) |

### 2.2 Interactive Warm L2 Latency (50 ms Service Gate)

Target file: real `6,336 B` Rust source module edited in place between every MCP call.

| Workload | Edits / Calls | p50 | p95 | p99 | Max | Deadline Misses (>50 ms) | Stale / Errors |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Single-agent warm MCP `outline` | 1,000 edits | **4.35 ms** | **5.36 ms** | **5.81 ms** | 9.41 ms | **0** | **0** |
| 2 concurrent MCP agents (writer edits + simultaneous read-only `outline`) | 200 edits + 340 RO calls | **4.36 ms** | **5.50 ms** | **6.49 ms** | 30.94 ms | **0** | **0 writer stale / 0 RO errors** |

Warm `p95` (**5.36 ms** single-agent, **5.50 ms** concurrent) is **~9× faster** than the 50 ms service deadline in [ARCHITECTURE.md](ARCHITECTURE.md).

### 2.3 Cold CLI `boot` Latency & Deep Integrity Scaling

| Ledger Depth | `engram.db` Size | Cold `boot` p50 | Cold `boot` p95 | Cold `boot` Max |
| --- | ---: | ---: | ---: | ---: |
| 10 snapshots | 260 KiB | **26.87 ms** | **34.75 ms** | 37.48 ms |
| 100 snapshots | 516 KiB | **34.65 ms** | **41.08 ms** | 42.12 ms |
| 500 snapshots | 2.05 MiB | **63.46 ms** | **66.70 ms** | 68.07 ms |

Full `engram check` at **500 snapshots** (SQLite `integrity_check`, `foreign_key_check`, external-content FTS5 `integrity-check`, all revision/bucket/root/snapshot SHA-256 preimages, and materialized `blocked_stories`): **109.75 ms**.

### 2.4 MCP Tool Schema Token Tax (`tools/list`)

| Launch Mode | Tool Count | JSON Bytes | Approx. Schema Tokens (~bytes/4) |
| --- | ---: | ---: | ---: |
| Read-only MCP (default) | 11 | 5,541 B | ~1,385 tokens |
| `--allow-cache-refresh` | 12 | 5,962 B | ~1,491 tokens |
| `--allow-cache-refresh --allow-write` | 17 | 8,849 B | ~2,212 tokens |
| Direct CLI (`engram <cmd>`) | — | 0 B | **0 tokens** |

---

## 3. Paired Fresh-Session Resume Experiment (Arm A vs Arm B vs Arm C)

**Setup:** 27 randomized fresh-session runs (`3 tasks × 3 arms × 3 replications`) using `deepseek-v4.1-flash-1017` via Pi (`PI_OFFLINE=1`, 90 s per-run timeout) against the seeded 40-crate monorepo:
- **T1:** Retrieve prior architectural decisions + current wave ticket status.
- **T2:** Identify dependency blocker in ticket DAG + safety constraints.
- **T3:** Locate verified symbol spans and SSRF target placement.

| Arm | Exact Pass Rate | Median Total Prompt Tokens | Median Uncached Input | Median Output | Median Tool Calls | Median Wall Time |
| --- | :---: | ---: | ---: | ---: | ---: | ---: |
| **Arm A:** Concise ~320-tok handoff | `6/9` *(note 1)* | **14,812** | **1,529** | **674** | **4** | **7.32 s** |
| **Arm B:** No memory (rediscover) | `5/9` *(2 timeouts)* | 230,617 | 28,700 | 4,149 | 30 | 47.30 s |
| **Arm C:** Direct Engram CLI | **`7/9`** *(0 timeouts)* | 25,060 | 2,916 | 1,234 | 6 | 12.36 s |

*Note 1:* Arm A missed `T2` (`0/3`) only because the prose handoff wrote `"Completed"` while the strict checker looked for the literal ticket status token `"done"`; semantically Arm A answered `9/9`. Arm C missed `SW-M6` on 2/3 of `T2` because the agent read `boot`/`ready` without following up on blocked downstream dependents.

**Honest takeaway:**
1. Against **no memory (Arm B)**, Engram CLI is a decisive win: **9.2× fewer total tokens**, **9.8× fewer uncached tokens**, **5× fewer tool calls**, **3.8× faster**, and zero exploration timeouts.
2. Against a **fresh curated ~320-token handoff (Arm A)**, Arm A beats Engram CLI by **1.7×** on token/latency cost for single-turn reads. Do not justify Engram with "420 vs 14,000 tokens" against an existing concise handoff; justify it for **verified freshness, structured DAG state, concurrent leases, and multi-day persistence**.

---

## 4. Real 3-Agent Orchestrator Battle-Test (Sidewise Wave 2.1 — Story `SW-M5`)

We orchestrated three real worker models on an isolated linked worktree of `navo` implementing Sidewise Wave 2.1 story `SW-M5` (SSRF IP guard in `crates/sidewise-git-remote`):

1. **Scout (Hydrogen / `flash`, read-only):** Ran `engram boot`, `inspect --verify-evidence`, `outline`, and `recall`. Verified live evidence `F2` = `matching`, located exact `lib.rs` / transport spans, and logged 5 parser/CLI friction items.
2. **Implementer (DeepSeek v4.1 Flash via Pi, `ENGRAM_STORY=SW-M5`):**
   - The opt-in Pi extension (`adapters/pi/engram-lease.ts`) automatically claimed `SW-M5` (`claimId=2`, `harness=pi`, `model=deepseek-v4.1-flash-1017`).
   - Implemented `crates/sidewise-git-remote/src/ssrf.rs` (301 lines, `#![forbid(unsafe_code)]`, 11 unit tests) and `lib.rs` exports; passed `cargo clippy --all-targets -- -D warnings` and `cargo test -p sidewise-git-remote` (`42/42` unit + integration tests).
   - Indexed `ssrf.rs` (`checked:1, indexed:1`) and committed `SW-M5` `todo -> doing -> done` + verified finding `F3` (`sha1:742bae53...`).
   - Engram atomically revoked the `SW-M5` lease and unblocked downstream story `SW-M6` in `ready`. Logged 9 candid CLI UX friction items.
3. **Independent Reviewer (Neon / `xhigh`, read-only):**
   - Verified `engram check` (`ok`, 3 snapshots), `F3` live evidence (`matching`), `SW-M6` unlocked in `ready`/`boot`, `claims: []`, and `recall "check_remote_ip"` returning verified span `ssrf.rs:38-46`.
   - Caught genuine security bypasses in DeepSeek's SSRF guard (IPv6-embedded IPv4 transition prefixes: NAT64 `64:ff9b::/96`, IPv4-compatible `::/96`, SIIT, 6to4 `2002::/16`, Teredo `2001::/32`, plus non-global RFC 6890 ranges) — validating the orchestrator pattern of pairing a fast coder with an independent reviewer.

---

## 5. Friction Discovered: Fixed in v1.0 Round 3 vs v1.1 Backlog

### Fixed Before Sealing v1.0 (Round 3)
1. **Truncated Rust/TS generic signatures & mangled lifetimes (`src/source/parser.rs`, `PARSER_VERSION = 4`):** Stopped `extract_signature_slice` from stripping trailing `>` on `Result<T, E>` / `Promise<Array<T>>`, preserved Rust lifetimes (`'a`, `'_`, `'static`) verbatim instead of redacting to `'...'`, and preserved `Iterator<Item = u8>` and type alias `=` RHS.
2. **CLI/docs ergonomics drift (`src/transport/cli.rs`, `cli_args.rs`):** Added `--kind story|epic` CLI aliases for `inspect`, accepted both positional and `--path`/`--query` flags on `outline`, `recall`, `memory-search`, and `index`, added concise secret-screened clap error hints on invalid flags, and added a 3-line `changes[]` JSON example to `engram commit --help`.
3. **Gemini 4 Carbon High P1 & P2 hardening:** Set `busy_timeout(250 ms)` before open-time verification; preserved `Busy`/`DiskFull`/`IoError` vs `Corrupt` on SQLite reads; incremented `claimAttempt` after `lease_lost` across Pi, Claude Code, and Codex adapters; fixed bare relative paths in `backup`/`restore`; enforced FD confinement before reading `.gitignore`; enabled `.require_git(false)` + linked-worktree `info/exclude` in walker; resolved OS `pathKey` before `peek_file_gen`; moved shell adapter state to private `${ENGRAM_DATA_DIR}/adapter-state` with macOS `shasum`/`mkdir`-lock fallbacks; propagated `--read-only` accurately to `status`, `backup`, and `check`.

### Candidate Improvements for v1.1 (Require Schema / Wire Changes Beyond Frozen v1.0)
1. **Shrink `cache.db` disk footprint (currently 193 MiB for 4,510 files):** 81% of rows (`310k/383k`) are syntactic call sites repeating `path_key` + `blob_id` and indexed into `symbol_fts`. Normalizing `file_id` FK and making call-site FTS indexing optional or separate should cut `cache.db` size by **4–6×** and accelerate full indexing.
2. **Partial ticket transition operation (`ticket.patch` / `ticket.status`):** Currently `ticket.put` requires repeating the entire ticket payload (`title`, `epic`, `priority`, `owner`, `acceptance`) twice for `todo -> doing -> done`.
3. **Commit ergonomics (`commit --dry-run` and applied-change summary in receipt):** Lets agents validate `changes[]` without consuming a `requestId` and avoids follow-up `inspect`/`claims` calls just to confirm applied transitions.
4. **Lease heartbeat audit summary on terminal activity events:** Because `heartbeat` updates `claim_heads` in-place (avoiding append-only event bloat), recording `lastHeartbeatAt` and `beatCount` on terminal `released`/`revoked`/`expired` events would make post-mortem `activity` audits unambiguous.
5. **Higher default `outline` budget:** A single 301-line Rust file truncated under the default response budget, forcing a second paged `outline` call.

---

## 6. Explicit Untested Scope

The following platforms were **NOT** executed on native hardware (reported as **UNTESTED**):
- **Windows native runtime (`#[cfg(not(unix))]`):** Cross-checked via `wincheck.sh clippy --all-targets -- -D warnings` (MSRV `1.99`, 0 warnings), but live NTFS/Defender behavior, Unicode case-folding, volume-serial + file-ID identity, and Windows user-only ACL verification remain **UNTESTED**.
- **macOS native runtime:** APFS case/normalization-insensitive `pathKey` behavior and `shasum`/`mkdir`-lock shell adapter fallback paths remain **UNTESTED**.


---

## 7. Engram v1.3 (`engram resume`) Drift-Aware Resume Experiment (2026-11-29)

**Date:** 2026-11-29 (Europe/Bucharest)  
**Target:** `engram 1.3.0` (`4a28ecc`, schema `v4`)  
**Testbed:** Isolated detached worktree of the 40-crate Rust monorepo (`navo` commit `de3b0386`, `4,593` indexed files) and disposable `ENGRAM_DATA_DIR`.  
**Model:** `qwen-token-plan/deepseek-v4.1-flash-1017` via Pi (`--thinking max`, `PI_OFFLINE=1`, `--no-session --no-extensions --no-skills --no-context-files --no-mcp`, `120 s` per-run timeout).

### 7.1 Indexing & `resume` Latency (Same Build & Checkout)

| Operation | Measured Result | Notes |
| --- | ---: | --- |
| First index, empty Engram cache (`engram index --all`) | **6.09 s** | `4,593` indexed files |
| Repeat index, unchanged checkout (7 warm runs) | **0.48 s median** | Range `0.48–0.49 s` (`[0.478, 0.477, 0.488, 0.484, 0.485, 0.494, 0.477]`) |
| `engram --read-only resume --story UPD-1` (7 runs) | **31.21 ms median** | Includes SQLite ledger read, `gix` HEAD, and live worktree blob verification |

### 7.2 Paired Drift-Aware Resume Experiment (`3 tasks × 3 arms × 3 repeats = 27 runs`)

All three arms had full read/bash access to discoverable repository ground truth (baseline notes committed in `docs/audit-bench/status.md` + `docs/audit-bench/deps.md`, git history, and live working tree):
- **T1 (Unrelated commit — safe to trust prior check):** `README.md` committed after handoff; `HEX-1` tracked file `crates/navo-fs/src/durable_replace.rs` unchanged; `f3-gui-save` remains `untested`.
- **T2 (Silent uncommitted edit + dependency transition):** `crates/navo-app/src/updater/service.rs` modified locally without committing AND upstream `UPD-0` moved `doing -> done` after handoff.
- **T3 (Clean resume + symbol lookup):** Locate `load_sheets` line number in `crates/navo-structured/src/table/sources/sqlite.rs` and confirm file unchanged since handoff.

| Arm | Exact / Semantic Pass | Timeouts | Median Prompt Tokens | Median Uncached Input | Median Output | Median Tool Calls | Median Wall Time |
| --- | :---: | :---: | ---: | ---: | ---: | ---: | ---: |
| **Arm C:** Engram 1.3.0 (`engram resume`) | **9/9** | **0** | **10,479** | **2,546** | **880** | **6** | **9.10 s** |
| **Arm B:** Start from scratch (no memory) | 7/9 | 2 | 45,313 | 9,601 | 2,667 | 11 | 22.48 s |
| **Arm A:** Written handoff note (re-verified) | 9/9 | 0 | 52,096 | 18,688 | 2,690 | 15 | 23.71 s |

#### Per-Task Medians (3 repeats per cell)

| Task | Arm C (`engram resume`) | Arm A (Written Handoff) | Arm B (Start from Scratch) |
| --- | ---: | ---: | ---: |
| **T1** (unrelated commit) | **50,687 tok** · 29.11 s (3/3) | 82,455 tok · 26.61 s (3/3) | 92,762 tok · 24.22 s (3/3) |
| **T2** (uncommitted edit + dep `done`) | **5,458 tok** · **5.71 s** (3/3) | 191,365 tok · 45.85 s (3/3) | 335,702 tok · 120.01 s (1/3, 2 timeouts) |
| **T3** (clean resume + symbol) | **9,842 tok** · **8.39 s** (3/3) | 14,007 tok · 10.94 s (3/3) | 15,160 tok · 11.69 s (3/3) |

**Verdict vs. v1.0:**
- In the v1.0 experiment (Section 3), where tasks asked only for static facts from a guaranteed-fresh handoff, a written handoff stayed cheaper than Engram (`14,812` vs `25,060` tok).
- In v1.3, once resuming requires **verifying whether prior checks and dependencies are still valid against the live worktree**, `engram resume` wins on every task: **77% fewer median prompt tokens** than starting from scratch (`10,479` vs `45,313`, `4.3×`), **80% fewer** than re-verifying a written handoff (`10,479` vs `52,096`, `5.0×`), **2.5× faster** (`9.10 s` vs `22.48 s` / `23.71 s`), and **9/9 pass with 0 timeouts**. On T2 specifically (uncommitted local edit + completed dependency), `engram resume` answered in **5,458 tokens / 5.71 s** (`35×` fewer tokens than re-verifying prose, `61×` fewer than rediscovering from scratch).

---

## 8. Engram v1.4 (`scopePaths` + `engram brief`) Multi-Model Benchmark (2026-11-29)

To test the complete path-scoped invariant architecture (`scopePaths` on `memory_rev`, schema migration `v4 → v5`) and the delegated subagent packet generator (`engram brief --story ID`), we ran a paired benchmark on **`engram 1.4.0` (commit `0f55958`, 2026-11-29)** against an isolated detached worktree of Navo (`de3b0386`, `4,593` indexed files) across **three distinct models** (`63` total trials: `27` on Qwen 4 Max, `27` on DeepSeek v4.1 Flash, and `9` paired trials on Gemini 4 Neon Medium).

### 8.1 Indexing, `brief` latency & `boot --budget 600` stress check

Ten invariants were seeded into the ledger (2 global + 8 path-scoped across `crates/navo-fs/`, `crates/navo-app/src/updater/`, `crates/navo-structured/`, `crates/navo-ui/`, `crates/navo-term/`, `crates/navo-index/`, and `crates/navo-app/src/button_bar/`). Equivalent markdown rules (`docs/audit-bench/rules.md`), status notes, and dependency trackers were committed in the worktree so Arms A and B had full access to the same information.

| Measurement (`engram 1.4.0`, `0f55958`) | Result |
| --- | ---: |
| First index, empty Engram cache (`4,593` files) | **5.88 s** (5.73–5.88 s across 3 clean worktrees) |
| Repeat index, unchanged checkout (7 warm runs) | **0.47 s median** (`0.46–0.48 s`) |
| `engram brief --story ID` latency (7 runs) | **31.0 ms median** (`28.1–31.8 ms`) |
| `engram boot --budget 600` with 10 seeded rules (8 scoped + 2 global) | **PASS** (no `pins_over_budget`) |
| Unrelated domain rules filtered out per story (`HEX-1`, `UPD-1`, `SQL-1`) | **7 of 8 excluded automatically** |

### 8.2 Three-task scoped-brief & drift-aware protocol

All three arms answered the exact same JSON schema on three tasks drawn from the Navo audit (120 s per-run timeout):

- **T1 (`HEX-1` — unrelated commit + scoped rule):** An unrelated file was committed after handoff. Report whether `durable_replace.rs` changed (`false`), `f3-gui-save` status (`untested`), and the exact `crates/navo-fs/` invariant ID (`INV-NTFS-REPLACE`).
- **T2 (`UPD-1` — uncommitted local edit + dependency change + scoped rule):** `updater/service.rs` had an uncommitted local edit and upstream dependency `UPD-0` moved from `doing` to `done`. Report whether the prior `downgrade-compat-unit` pass is still valid (`false`), `UPD-0` status (`done`), and `INV-UPD-SCHEMA`.
- **T3 (`SQL-1` — clean symbol lookup + scoped rule):** No drift occurred. Report the exact Rust function (`load_sheets`), line number (`329`), drift (`false`), and `INV-SQL-ESCAPE`.

### 8.3 Results by model (`engram 1.4.0`, `0f55958`)

#### A. Qwen 4 Max (`qwen-token-plan/qwen4-max --thinking max`, 27 runs via `pi`)

| Arm | Runs | Pass (Strict) | Timeouts | Median Prompt Tok | Median Uncached | Median Tool Calls | Median Wall Time |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **C: Engram v1.4 (`brief`)** | **9** | **9/9** | **0** | **6,150** | **2,097** | **4** | **11.09 s** |
| A: Written handoff | 9 | 9/9 | 0 | 16,965 | 4,456 | 8 | 22.63 s |
| B: Start from scratch | 9 | 9/9 | 0 | 19,440 | 4,038 | 9 | 25.41 s |

Per-task medians (Qwen 4 Max — Engram wins all three tasks):

| Task | Arm A (Written handoff) | Arm B (Start from scratch) | Arm C (Engram `brief`) |
| --- | --- | --- | --- |
| **T1** (unrelated commit + rule) | 12,185 tok · 16.14 s (`3/3`) | 16,070 tok · 21.82 s (`3/3`) | **6,150 tok · 11.09 s (`3/3`)** |
| **T2** (uncommitted edit + dep + rule) | 49,573 tok · 38.58 s (`3/3`) | 25,531 tok · 33.22 s (`3/3`) | **3,102 tok · 6.99 s (`3/3`)** |
| **T3** (clean lookup + rule) | 13,394 tok · 21.61 s (`3/3`) | 10,406 tok · 20.98 s (`3/3`) | **6,836 tok · 12.81 s (`3/3`)** |

#### B. DeepSeek v4.1 Flash (`qwen-token-plan/deepseek-v4.1-flash-1017 --thinking max`, 27 runs via `pi`)

| Arm | Runs | Pass (Strict) | Timeouts | Median Prompt Tok | Median Uncached | Median Tool Calls | Median Wall Time |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **C: Engram v1.4 (`brief`)** | **9** | **9/9** | **0** | **18,498** | **4,544** | **9** | **11.21 s** |
| A: Written handoff | 9 | 9/9 | 0 | 27,350 | 8,747 | 14 | 17.78 s |
| B: Start from scratch | 9 | 8/9 | 1 | 38,150 | 11,241 | 11 | 15.85 s |

Per-task medians (DeepSeek v4.1 Flash):

| Task | Arm A (Written handoff) | Arm B (Start from scratch) | Arm C (Engram `brief`) |
| --- | --- | --- | --- |
| **T1** (unrelated commit + rule) | **22,518 tok** · 13.96 s (`3/3`) | 38,150 tok · 15.21 s (`3/3`) | 33,167 tok · 18.91 s (`3/3`) |
| **T2** (uncommitted edit + dep + rule) | 136,275 tok · 28.54 s (`3/3`) | 440,698 tok · 96.15 s (`2/3`, 1 timeout) | **14,555 tok · 11.08 s (`3/3`)** |
| **T3** (clean lookup + rule) | 15,586 tok · 11.44 s (`3/3`) | **13,601 tok** · 12.47 s (`3/3`) | 21,168 tok · 13.89 s (`3/3`) |

*Candid note on DeepSeek:* Even after `engram brief` returned exact drift status and scoped rules in 1 command, DeepSeek often executed 5–10 redundant `git`/`read` checks on clean tasks (T1, T3), causing a written handoff or direct read to use fewer tokens on those two clean tasks. Overall across all 27 runs, Engram still led (`18,498` vs `27,350` / `38,150`, `11.21 s`, `9/9` pass vs `8/9`).

#### C. Gemini 4 Neon Medium (`gemini-4-neon-medium`, 9 paired runs via `agy`, 1× quota)

| Arm | Runs | Pass (Strict) | Timeouts | Median Prompt Tok | Median Uncached | Median Tool Calls | Median Wall Time |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **C: Engram v1.4 (`brief`)** | **3** | **3/3** | **0** | **45,592** | **19,947** | **2** | **24.79 s** |
| A: Written handoff | 3 | 3/3 | 0 | 67,266 | 24,986 | 5 | 31.91 s |
| B: Start from scratch | 3 | 3/3 | 0 | 71,738 | 22,853 | 6 | 28.82 s |

Per-task results (Gemini 4 Neon Medium — Engram wins all three tasks; `agy` includes ~18–20k workspace/tool system prompt per turn):

| Task | Arm A (Written handoff) | Arm B (Start from scratch) | Arm C (Engram `brief`) |
| --- | --- | --- | --- |
| **T1** (unrelated commit + rule) | 67,266 tok · 7 calls · 31.91 s | 71,752 tok · 5 calls · 29.58 s | **45,592 tok · 2 calls · 32.58 s** |
| **T2** (uncommitted edit + dep + rule) | 102,421 tok · 5 calls · 56.16 s | 67,255 tok · 7 calls · 28.82 s | **29,617 tok · 1 call · 16.00 s** |
| **T3** (clean lookup + rule) | 59,398 tok · 4 calls · 21.77 s | 71,738 tok · 6 calls · 28.52 s | **49,931 tok · 3 calls · 24.79 s** |

### 8.4 Release progression summary (`v1.0` → `v1.3` → `v1.4`)

Each release evaluated a progressively harder workflow matching what shipped in that version; rows are listed side by side with their exact task scope rather than merged into one synthetic score:

| Release | Command & scope | Model & runs | Engram median tok | Written handoff | Start from scratch | Engram pass & time |
| --- | --- | --- | ---: | ---: | ---: | --- |
| **v1.0** | `boot` + `recall` (static codebase orientation) | DeepSeek v4.1 Flash (27 runs) | 25,060 | **14,812** | 230,617 | 7/9 literal · 12.36 s |
| **v1.3** | `resume` (live file drift + check/dep staleness) | DeepSeek v4.1 Flash (27 runs) | **10,479** | 52,096 | 45,313 | 9/9 · 9.10 s |
| **v1.4** | `brief` + `scopePaths` (drift + scoped domain rules) | Qwen 4 Max (27 runs) | **6,150** | 16,965 | 19,440 | 9/9 · 11.09 s |
| **v1.4** | `brief` + `scopePaths` (drift + scoped domain rules) | DeepSeek v4.1 Flash (27 runs) | **18,498** | 27,350 | 38,150 | 9/9 · 11.21 s |
| **v1.4** | `brief` + `scopePaths` (drift + scoped domain rules) | Gemini 4 Neon Medium (9 runs, `agy`) | **45,592** | 67,266 | 71,738 | 3/3 · 24.79 s |

---

## 9. Identical-Task Read-Only Ablation: `v1.0 (boot)` vs `v1.3 (resume)` vs `v1.4 (brief)` Across Three Models (105 Paired Runs, 2026-11-29)

*Scope note: All 105 runs in this section are **read-only resume & orientation tasks** (no code edits). See Section 10 for real end-to-end Rust coding & verification (`cargo test` + `clippy` + hidden specification tests).*

Because Sections 3 (`v1.0`), 7 (`v1.3`), and 8 (`v1.4`) each tested the progressively harder workflow shipped in that release, we ran a strict **apples-to-apples 5-arm ablation** on the **exact same three scenarios, exact same isolated Navo `de3b0386` worktree, exact same 10 seeded invariants (2 global + 8 path-scoped), and exact same binary (`engram 1.4.0`, `0f55958`)** across all three models (`105` total runs: `45` Qwen 4 Max, `45` DeepSeek v4.1 Flash, `15` Gemini 4 Neon Medium):

- **Start from scratch:** No handoff, no Engram CLI; inspect files and git directly.
- **Written handoff:** Fresh prose handoff note; verify freshness and find the crate's scoped rule manually.
- **v1.0 workflow (`boot` + `recall`):** Restricted to `engram --read-only boot --story <ID>`, `memory-search`, `outline`/`recall` (no `resume` or `brief`).
- **v1.3 workflow (`resume`):** Restricted to `engram --read-only resume --story <ID>` + `outline`/`recall` (no `brief`).
- **v1.4 workflow (`brief` + `scopePaths`):** Full `engram --read-only brief --story <ID>` + `outline`/`recall`.

### 9.1 Overall Medians on Identical Tasks (All 3 Models)

| Model & harness | Start from scratch | Written handoff | v1.0 (`boot`) | v1.3 (`resume`) | v1.4 (`brief`) | v1.0 → v1.4 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **Qwen 4 Max** (`pi`, 45 runs) | 19,440 tok · 25.4 s (`9/9`) | 16,965 tok · 22.6 s (`9/9`) | 48,545 tok · 88.5 s (`8/9`, 1 timeout) | 22,231 tok · 26.5 s (`9/9`) | **6,150 tok · 11.1 s (`9/9`)** | **−87% tok · 8.0× faster** |
| **DeepSeek v4.1 Flash** (`pi`, 45 runs) | 38,150 tok · 15.9 s (`8/9`, 1 timeout) | 27,350 tok · 17.8 s (`9/9`) | 73,417 tok · 37.3 s (`9/9`) | 34,972 tok · 19.7 s (`9/9`) | **18,498 tok · 11.2 s (`9/9`)** | **−75% tok · 3.3× faster** |
| **Gemini 4 Neon Medium** (`agy`, 15 runs) | 71,738 tok · 28.8 s (`3/3`) | 67,266 tok · 31.9 s (`3/3`) | 69,611 tok · 41.4 s (`3/3`) | 46,579 tok · 21.0 s (`3/3`) | **45,592 tok · 24.8 s (`3/3`)** | **−35% tok · 8 → 2 calls** |

### 9.2 Tool Calls & Uncached Input Progression (`v1.0` → `v1.3` → `v1.4`)

| Model | Median tool calls (`v1.0` → `v1.3` → `v1.4`) | Median uncached input (`v1.0` → `v1.3` → `v1.4`) |
| --- | --- | --- |
| **Qwen 4 Max** | `16` → `8` → **`4`** | `11,946` → `5,079` → **`2,097`** |
| **DeepSeek v4.1 Flash** | `22` → `11` → **`9`** | `12,204` → `6,172` → **`4,544`** |
| **Gemini 4 Neon Medium** (`agy`) | `8` → `2` → **`2`** | `24,145` → **`10,434`** → `19,947` |

### 9.3 Per-Scenario Medians (`v1.0` vs `v1.3` vs `v1.4` on Identical Tasks)

| Model & Scenario | v1.0 (`boot`) | v1.3 (`resume`) | v1.4 (`brief`) |
| --- | ---: | ---: | ---: |
| **Qwen 4 Max** · Unrelated commit & scoped rule | 41,050 tok · 45.0 s | 32,112 tok · 32.0 s | **6,150 tok · 11.1 s** |
| **Qwen 4 Max** · Stale verification & dep change | 134,915 tok · 95.2 s (`2/3`) | 11,439 tok · 18.5 s | **3,102 tok · 7.0 s** |
| **Qwen 4 Max** · Clean code lookup & rule | 246,091 tok · 100.8 s | 26,166 tok · 27.2 s | **6,836 tok · 12.8 s** |
| **DeepSeek v4.1 Flash** · Unrelated commit & scoped rule | 47,350 tok · 27.0 s | 38,440 tok · 23.5 s | **33,167 tok · 18.9 s** |
| **DeepSeek v4.1 Flash** · Stale verification & dep change | 137,428 tok · 58.8 s | 22,219 tok · 15.0 s | **14,555 tok · 11.1 s** |
| **DeepSeek v4.1 Flash** · Clean code lookup & rule | 43,368 tok · 21.9 s | 89,566 tok · 30.9 s | **21,168 tok · 13.9 s** |
| **Gemini 4 Neon Medium** · Unrelated commit & scoped rule | 66,599 tok · 41.4 s | 46,579 tok · 31.0 s | **45,592 tok · 32.6 s** |
| **Gemini 4 Neon Medium** · Stale verification & dep change | 69,611 tok · 49.8 s | 29,742 tok · 15.3 s | **29,617 tok · 16.0 s** |
| **Gemini 4 Neon Medium** · Clean code lookup & rule | 84,467 tok · 36.4 s | 50,381 tok · 21.0 s | **49,931 tok · 24.8 s** |

**Key scientific takeaway:** On identical drift + scoped-rule workloads, `v1.0 (boot)` was slower and more expensive than a written handoff because agents still had to inspect git state and search rules manually (`16–22` tool calls). Adding live drift detection in `v1.3 (resume)` cut tokens by **33%–54%** across every model, and adding structured scoped delegation packets in `v1.4 (brief)` cut tokens by a further **47%–72%** on Qwen 4 Max and DeepSeek (and won every single scenario on Qwen 4 Max and Gemini 4 Neon Medium).

---

## 10. End-to-End Rust Coding & Verification Benchmark (30 Real Editing Runs, 2026-11-29)

To test whether Engram's savings survive real code editing, compilation, and testing—not just read-only resume—we ran **30 real end-to-end Rust coding trials** across all three models on two real bugs in `crates/navo-structured/src/table/sources/sqlite.rs` (isolated worktree, pre-warmed isolated `CARGO_TARGET_DIR`, `240 s` timeout on `pi` models / `180–240 s` on `agy`):

1. **SQL-1 (`SQLite internal table filter`):** `load_sheets` used unescaped `name NOT LIKE 'sqlite_%'`, hiding legitimate user tables such as `sqliteCache` and `SQLITElogs`.
2. **SQL-2 (`UTF-8 char-boundary truncation`):** `format_text` sliced raw bytes at `MAX_TEXT_CELL_BYTES` (64 KiB), splitting multi-byte UTF-8 characters (such as 4-byte emoji) and injecting `U+FFFD` before `… (<total_bytes> bytes)`.

### 10.1 Independent Post-Run Grading Gate (All 4 Checks Required to Pass)

After each agent exited, the benchmark harness independently ran:
1. `cargo test -p navo-structured` (all existing tests plus the agent's new tests)
2. `cargo clippy -p navo-structured --all-targets -- -D warnings` (strict workspace lints, zero `unwrap`/`expect` in production code)
3. **Hidden specification integration test** injected after the agent exited (verifying `sqliteCache` + `SQLITElogs` + `sqliteView` visible and `sqlite_sequence` hidden for SQL-1; verifying a 65,537-byte multi-byte UTF-8 payload crossing byte 65,536 truncates with zero `U+FFFD` and exact byte suffix for SQL-2)
4. `git diff` verification confirming the agent added at least one new `#[test]` regression test.

### 10.2 Results Across All Three Models (`engram 1.4.0`)

| Model & runs | Engram v1.4 (`brief`) | Written handoff | Start from scratch | Engram vs Scratch |
| --- | --- | --- | --- | --- |
| **DeepSeek v4.1 Flash** (`pi`, 12 runs) | **171,395 tok · 68.7 s · 4/4 pass** (16.5 calls) | 381,315 tok · 114.2 s · 4/4 pass (25.5 calls) | 370,566 tok · 94.3 s · 4/4 pass (23.5 calls) | **−54% tok · 1.4× faster** |
| **Qwen 4 Max** (`pi`, 12 runs) | **212,141 tok · 136.5 s · 3/4 pass** (1 timeout, 18.5 calls) | 237,265 tok · 160.3 s · **4/4 pass** (22.5 calls) | 421,073 tok · 197.5 s · 2/4 pass (2 timeouts, 29.0 calls) | **−50% tok · 1.4× faster** |
| **Gemini 4 Neon Medium** (`agy`, 6 runs) | **294,481 tok · 104.0 s · 2/2 pass** (15.5 calls) | 404,913 tok · 133.8 s · 2/2 pass (20.0 calls) | 310,921 tok* · 140.8 s · 1/2 pass (1 timeout, 24.5 calls) | **2/2 pass vs 1/2 · 1.4× faster** |

*\*Note: `agy` does not emit final token usage when killed on timeout, so Neon Medium Scratch's `310,921` reflects only its single completed SQL-1 run (vs Engram's `218,185` on that same SQL-1 bug).*

### 10.3 Per-Bug Medians (End-to-End Coding)

| Model & Bug | Engram v1.4 (`brief`) | Written handoff | Start from scratch |
| --- | ---: | ---: | ---: |
| **DeepSeek** · SQLite filter fix | **104,335 tok · 39.8 s (`2/2`)** | 458,920 tok · 107.2 s (`2/2`) | 223,911 tok · 57.8 s (`2/2`) |
| **DeepSeek** · UTF-8 truncation fix | **312,697 tok · 105.8 s (`2/2`)** | 368,268 tok · 116.0 s (`2/2`) | 535,724 tok · 129.6 s (`2/2`) |
| **Qwen 4 Max** · SQLite filter fix | **143,957 tok · 98.2 s (`2/2`)** | 177,436 tok · 119.4 s (`2/2`) | 252,947 tok · 139.4 s (`2/2`) |
| **Qwen 4 Max** · UTF-8 truncation fix | 275,606 tok · 200.4 s (`1/2`, 1 timeout) | **328,767 tok · 199.5 s (`2/2`)** | 604,063 tok · 240.0 s (`0/2`, 2 timeouts) |
| **Neon Medium** · SQLite filter fix | **218,185 tok · 82.0 s (`1/1`)** | 441,173 tok · 117.9 s (`1/1`) | 310,921 tok · 101.6 s (`1/1`) |
| **Neon Medium** · UTF-8 truncation fix | **370,777 tok · 126.0 s (`1/1`)** | 368,654 tok · 149.7 s (`1/1`) | timeout @ 180 s (`0/1`) |

**Honest takeaway on real coding:** Even when the edit/compile/`cargo test` loop dominates total session cost, Engram v1.4 still cut median prompt tokens by **50%–54%** vs starting from scratch (and **11%–55%** vs written handoffs) and cut median wall time across every model. Aggregate pass rates were **10/10** for written handoffs (at 12%–122% higher token cost), **9/10** for Engram v1.4 (1 wall-time timeout on Qwen 4 Max UTF-8 truncation), and **7/10** for starting from scratch (3 timeouts).




## 11. Engram 1.5.0 vs 1.4.0: Isolated Benchmark (192 Runs, 2026-11-30)

**Setup.** Pi 1.7.0 with DeepSeek v4.1 Flash and Qwen 4 Max (thinking `max`), on a pinned clone of a multi-crate Rust workspace.
Four arms: `scratch` (no memory), `handoff` (a written note), `engram-1.4.0`, `engram-1.5.0` (built from `3fd7994`).
Three suites, three repeats each: `resume` (3 tasks, strict grader, 120 s), `discovery` (4 tasks, correct file and line range, 120 s, no handoff arm) and `coding` (2 bugs, four-part gate, 240 s).

**Isolation.** Every run saw only a fresh clone (restored before each run), an empty home, its own arm's binary and its own ledger. Coding runs were graded inside an offline sandbox.

### 11.1 Overall medians (both models)

| Suite | Arm | Pass | Prompt tokens | Tool calls | Wall |
| --- | --- | ---: | ---: | ---: | ---: |
| resume | scratch | 16/18 | 22,688 | 9 | 22.8 s |
| resume | handoff | 17/18 | 22,848 | 7 | 20.1 s |
| resume | engram 1.4.0 | 17/18 | 13,712 | 5 | 18.4 s |
| resume | **engram 1.5.0** | **18/18** | **11,278** | 5 | 14.8 s |
| discovery | scratch | 24/24 | 15,805 | 4.5 | 12.1 s |
| discovery | engram 1.4.0 | 24/24 | 65,144 | 13.5 | 36.1 s |
| discovery | **engram 1.5.0** | 24/24 | **13,238** | 6 | 12.3 s |
| coding | scratch | 11/12 | 346,631 | 25 | 161.1 s |
| coding | handoff | 10/12 | 252,349 | 23.5 | 131.8 s |
| coding | engram 1.4.0 | **12/12** | 200,681 | 18.5 | 131.4 s |
| coding | engram 1.5.0 | 10/12 | 194,737 | 17 | 117.3 s |

### 11.2 By model (median prompt tokens, passes)

| Suite · model | scratch | handoff | engram 1.4.0 | engram 1.5.0 |
| --- | ---: | ---: | ---: | ---: |
| resume · DeepSeek | 51,679 (7/9) | 38,125 (8/9) | 23,817 (8/9) | 14,102 (9/9) |
| resume · Qwen | 16,520 (9/9) | 14,152 (9/9) | 9,146 (9/9) | 5,908 (9/9) |
| discovery · DeepSeek | 22,087 (12/12) | n/a | 52,154 (12/12) | 17,851 (12/12) |
| discovery · Qwen | 9,567 (12/12) | n/a | 66,582 (12/12) | 10,652 (12/12) |
| coding · DeepSeek | 314,590 (6/6) | 220,413 (6/6) | 150,578 (6/6) | 152,534 (5/6) |
| coding · Qwen | 385,441 (5/6) | 252,349 (4/6) | 256,310 (6/6) | 215,694 (5/6) |

Median wall time by model, failed runs included.

| Suite · model | scratch | handoff | engram 1.4.0 | engram 1.5.0 |
| --- | ---: | ---: | ---: | ---: |
| resume · DeepSeek | 22.9 s | 16.4 s | 18.2 s | 16.7 s |
| resume · Qwen | 22.7 s | 23.3 s | 18.7 s | 13.5 s |
| discovery · DeepSeek | 9.2 s | n/a | 21.4 s | 10.9 s |
| discovery · Qwen | 14.4 s | n/a | 39.3 s | 14.6 s |
| coding · DeepSeek | 108.0 s | 85.2 s | 69.8 s | 83.5 s |
| coding · Qwen | 216.6 s | 192.4 s | 209.9 s | 153.7 s |

Coding medians over passing runs only, because a timed-out run shipped no fix. Arms that passed every run keep the all-runs figures.

| Models | Arm | Pass | Prompt tokens | Wall |
| --- | --- | ---: | ---: | ---: |
| both | scratch | 11/12 | 340,282 | 160.6 s |
| both | handoff | 10/12 | 225,025 | 116.8 s |
| both | engram 1.4.0 | 12/12 | 200,681 | 131.4 s |
| both | engram 1.5.0 | 10/12 | 194,737 | 104.2 s |
| DeepSeek | scratch | 6/6 | 314,590 | 108.0 s |
| DeepSeek | handoff | 6/6 | 220,413 | 85.2 s |
| DeepSeek | engram 1.4.0 | 6/6 | 150,578 | 69.8 s |
| DeepSeek | engram 1.5.0 | 5/6 | 191,734 | 74.0 s |
| Qwen | scratch | 5/6 | 340,282 | 211.3 s |
| Qwen | handoff | 4/6 | 225,025 | 149.7 s |
| Qwen | engram 1.4.0 | 6/6 | 256,310 | 209.9 s |
| Qwen | engram 1.5.0 | 5/6 | 197,740 | 139.0 s |

Rounding in §11: exact token halves go to even in the per-model figures, including where the passing-run table repeats them (150,578.5 shows 150,578), and up elsewhere (225,024.5 shows 225,025), while wall times are the raw floating-point medians formatted to one decimal.

### 11.3 What the numbers show

- **Resume:** 1.5.0 passed 18/18 and used about half the prompt tokens of both the written handoff and a fresh start.
- **Discovery:** 1.5.0 used 4.9x fewer prompt tokens than 1.4.0 and was 2.9x faster. 1.4.0 was clearly worse than plain search here. Against plain search, 1.5.0 is mixed: fewer tokens with DeepSeek, slightly more with Qwen.
- **Coding:** no pass-rate gain. 1.4.0 passed 12/12 and 1.5.0 10/12. All five coding failures (1.5.0: 2, handoff: 2, scratch: 1) were 240 s timeouts on the UTF-8 truncation bug with no code change. 1.5.0 used about the same tokens as 1.4.0, 23% fewer than the handoff note and 44% fewer than a fresh start.
- **CLI frictions** (failed calls by agents): `outline` without `--path` (32 times in resume), `recall` with `--path` but no `--query` (10), `recall --story` (4). These are candidates for 1.6.

### 11.4 Limits

- Small samples: 6 to 12 runs per model, suite and arm. One machine, varying load.
- The coding time limit is tight for Qwen (median wall time 154 to 217 s).
- Only Pi was measured. Claude Code and Antigravity runs, Windows and macOS are untested.
- The benchmarked 1.5.0 binary predates the read-only data directory fixes. These runs used writable ledgers, so the fixes do not apply to them.
- An earlier 144-run pass without sandboxing is superseded and not used: 6 of its 36 `scratch` and `handoff` resume runs read files outside their clone.
