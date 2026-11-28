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
