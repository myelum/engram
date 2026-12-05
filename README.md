<!-- Graphics are generated: uv run tools/readme_art/build.py --fonts <folder> -->

# <picture><source media="(prefers-color-scheme: dark)" srcset="assets/readme/hero-dark.svg"><img src="assets/readme/hero-light.svg" alt="engram. Pick up where the last agent stopped. Example memories cool over 120 days: their words grow thinner, and those below heat 32 stop reaching the next session." width="100%"></picture>

**Local, verifiable project memory and code index for coding agents.** Start a new session in any harness and pick up the exact same story: what was decided, which checks are still valid against today’s files, which rules apply to this folder, and where the code lives right now.

One Rust binary. One auditable SQLite Merkle ledger (`engram.db`) and one disposable per-worktree code index (`cache.db`). No embeddings, no vector DB, no account, no cloud service, and no background daemon.

**v1.7.1** · [1.7 results and token experiments](docs/ENGRAM-1.7-EVIDENCE.md) · [Live showcase & benchmarks](https://engram.erzago.duckdns.org/) · [Benchmark report](docs/BENCHMARK-REPORT.md) · [Architecture](docs/ARCHITECTURE.md)

## Install

Rust **1.99** or newer. From this checkout:

```sh
cargo install --path .
engram admin init
engram admin index --all
```

`cargo install --path .` puts `engram` on `PATH`. `engram admin` lists the operator commands, including `init`, `index` and `mcp`. Those three still run as hidden top-level aliases (`engram init`, `engram mcp`); `engram --help` shows the everyday verbs (`brief`, `recall`, `remember`, `handoff`, `ticket`, `admin`).

```sh
engram admin boot
engram brief
engram brief "fix the retry loop"
engram remember --kind invariant --title "Atomic NTFS replace" \
  --text "Use ReplaceFileW to preserve ADS and explicit DACLs." \
  --scope crates/my-fs/ --pin
engram brief --story S42 --resume
engram admin check
```

Hook up one harness. [Grok Build](#works-with-grok-build) is the short path below. Claude Code, Pi and Antigravity adapters are in [adapters/README.md](adapters/README.md). Codex has no adapter: point it at the same CLI or at stdio MCP.

```sh
grok mcp add engram -- engram admin mcp --allow-cache-refresh
```

---

## Why we built this

We build large multi-crate software across long sessions and multiple agent harnesses (Claude Code, Codex, Pi, Antigravity, Grok Build). Every handoff between sessions kept failing in the same three ways:

1. **Starting from scratch burns context.** Re-reading a 40-crate workspace to orient a fresh agent routinely costs 45k–440k prompt tokens and triggers exploration timeouts before a single line is edited.
2. **Prose handoffs silently go stale.** A markdown note looks cheap until someone edits a file locally, closes an upstream dependency, or runs a check on Linux while Windows stays untested. The next agent either trusts stale prose or spends 50k–190k tokens re-verifying git state by hand.
3. **Global rule dumps blow up prompt budgets.** Pinning every subsystem’s invariants into every session crowds out actual work (or fails tight budgets outright), even when a worker only touches one crate.

We did not want another cloud SaaS tracker or a fuzzy embedding RAG layer that guesses which chunks might still be true. We wanted **deterministic, hash-verified local state**: if a tracked file’s live bytes changed since the last handoff, Engram tells the next agent immediately that the prior passing check is stale; if a rule only applies to `crates/navo-fs/`, only stories touching `crates/navo-fs/` receive it.

---

## A handoff, without the transcript

One agent reproduces a bug, records the failing probe and the crate invariant, and saves a handoff. Tomorrow, a different harness picks up story `HEX-1`. It does not need yesterday’s 200-turn transcript—it needs the live brief:

```sh
engram brief --story HEX-1 --format md
engram recall durable_replace
```

- **`boot`** packs a bounded general orientation packet (global pinned invariants, ready stories, latest handoff).
- **`brief --story ID --resume`** (alias `resume`) compares saved handoff baselines (`git HEAD` + tracked file hashes + prior checks + dependency statuses) against your live working tree and marks drifted checks `needs_recheck`.
- **`brief --story ID`** builds a delegation-ready packet for a worker: goal, path-scoped rules matching the story’s files, input files, check drift, dependency changes, and expected evidence.
- **`brief` and `brief "task"`** summarise the dirty worktree, or gather verified symbols, linked memories and one test for a task.
- **`recall` / `outline`** reads the local `gix` + `tree-sitter` index and verifies hits against live working bytes before returning a signature and line span.

<details>
<summary><strong>Inside the boot &amp; brief contract</strong> · example JSON CLI response</summary>

```json
{
  "v": 1,
  "ok": true,
  "data": {
    "snapshot": "7d1424093163d5ac5fe49ee4e6e6fea22e35db28f769a42a6db542a36d49be81",
    "asOf": "2026-11-29T12:00:00Z",
    "hot": [
      {
        "id": "D17",
        "kind": "decision",
        "text": "Verify file bytes even when size and mtime match.",
        "heat": 950
      }
    ],
    "ready": [],
    "focus": {"kind": "story", "id": "S42", "title": "Test same-size edits"}
  },
  "truncated": false
}
```

Illustrative data, formatted for reading. Both CLI and stdio MCP share the same compact JSON `RequestV1` envelope with strict `cl100k_base` token budgets.

</details>

---

## What survives a session

### Decisions, with verifiable history

Each commit names its parent and chains into a SHA-256 Merkle ledger (`engram check` verifies SQLite integrity, foreign keys, FTS5, and every snapshot hash). Rollback appends a new snapshot rather than erasing history.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/history-dark.svg">
  <img src="assets/readme/history-light.svg" alt="Snapshots A, B and C, then R. Rolling back to A adds R, which restores what was known at A. Nothing is erased and the files stay at version 3." width="100%">
</picture>

### Memories that cool (and rules that stay scoped)

Not everything stays worth reading. Each memory kind loses half its heat on its own schedule, and `boot` omits entries below heat `32` while keeping them searchable via `recall --memories`. Global pinned invariants never cool; **path-scoped invariants (`--scope <prefix>`)** stay out of global `boot` noise and load automatically in `brief` (delegate or resume) only when a story touches those paths.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/cooling-dark.svg">
  <img src="assets/readme/cooling-light.svg" alt="Heat over 120 days. A file pointer halves every 2 days, an open blocker every 7, a finding every 14, a decision every 30 and an invariant every 90. A pinned memory never cools." width="100%">
</picture>

### Stories, dependencies, and fenced leases

`ticket ready` answers *what is unblocked?* A fenced claim answers *who owns it right now?* Claims survive across turns while an agent works, renew via `heartbeat`, release cleanly or revoke atomically on `commit`, and expire automatically without marking work done if a worker dies.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/claims-dark.svg">
  <img src="assets/readme/claims-light.svg" alt="An agent claims story S42 with fence 81 and dies. Ninety seconds after its last heartbeat the claim is stale. A second agent claims it with fence 94, and the first agent's late release is refused." width="100%">
</picture>

### Code by verified reference, across every harness

In-process `gix` + `tree-sitter` indexes declarations and call sites into SQLite FTS5 (`4,593` files in `5.88 s` cold, `0.47 s` median warm on a 40-crate Rust workspace). Claude Code, Pi, Antigravity and Grok Build share that **JSON CLI and stdio MCP** through opt-in adapters. Codex uses the same CLI and MCP and has no adapter. CI can call the CLI. Linked Git worktrees share one ledger while keeping isolated code caches.

---

## Works with Grok Build

Grok Build (the `grok` CLI, and the Agents Window) uses the same binary as every other harness. `ENGRAM_HARNESS=grok-build`. Nothing runs until you register it. Full notes, including leases, are in [adapters/README.md](adapters/README.md).

**MCP.** `grok mcp add` writes `~/.grok/config.toml`. `--scope project` writes `.grok/config.toml` in the repo instead.

```sh
grok mcp add engram -- engram admin mcp --allow-cache-refresh
```

```toml
[mcp_servers.engram]
command = "engram"
args = ["admin", "mcp", "--allow-cache-refresh"]
```

Add `--allow-write` only when the model should change the ledger. Omit it for a read-only reviewer.

**Hooks.** The two surfaces do not share a config file.

- **Terminal UI.** Copy [adapters/grok-build/hooks.tui.json](adapters/grok-build/hooks.tui.json) to `~/.grok/hooks/engram.json`, or to `<repo>/.grok/hooks/engram.json`, and replace `/path/to/engram` with your checkout. A project hook needs `/hooks-trust` (or `grok --trust`) the first time. `SessionEnd` defaults to a **1.5s** timeout and clips anything above 60s, so the file sets **15s**: long enough for the auto checkpoint, inside the clip. The Terminal UI ignores stdout on passive events (`SessionStart`, `PostToolUse`, `SessionEnd`), so this file does not register the boot block or the file notes. It does save the checkpoint, and it keeps a story lease when `ENGRAM_STORY` is set.
- **Agents Window.** Copy [adapters/grok-build/hooks.agents.json](adapters/grok-build/hooks.agents.json) to `~/.cursor/hooks.json` or `<repo>/.cursor/hooks.json` (the Agents Window paths), with the same path edit. One `sessionStart` command returns a single `additional_context` (boot block, then the whole handoff) and sets `env.ENGRAM_HARNESS=grok-build`. `postToolUse` on `Read` or `Write` returns file notes the same way. `sessionEnd` uses the same 15s timeout.

---

## Measured benchmarks (105 read-only runs + 30 end-to-end Rust coding runs)

### 1. Read-only resume & orientation (105 identical-task runs, `v1.0` → `v1.4`)

Measured apples-to-apples on the **exact same 3 read-only drift + scoped-rule scenarios** against an isolated 40-crate Rust monorepo (`4,593` indexed files, `engram 1.4.0` commit `0f55958`, no code edits):

| Model & runs | Start from scratch | Written handoff | v1.0 (`boot`) | v1.3 (`resume`) | v1.4 (`brief`) | v1.0 → v1.4 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **Qwen 4 Max** (`pi`, 45 runs) | 19,440 tok (`9/9`) | 16,965 tok (`9/9`) | 48,545 tok (`8/9`) | 22,231 tok (`9/9`) | **6,150 tok (`9/9`, 11.1 s)** | **−87% tok · 8.0× faster** |
| **DeepSeek v4.1 Flash** (`pi`, 45 runs) | 38,150 tok (`8/9`) | 27,350 tok (`9/9`) | 73,417 tok (`9/9`) | 34,972 tok (`9/9`) | **18,498 tok (`9/9`, 11.2 s)** | **−75% tok · 3.3× faster** |
| **Gemini 4 Neon Medium** (`agy`, 15 runs) | 71,738 tok (`3/3`) | 67,266 tok (`3/3`) | 69,611 tok (`3/3`) | 46,579 tok (`3/3`) | **45,592 tok (`3/3`, 24.8 s)** | **−35% tok · 8 → 2 calls** |

### 2. End-to-end Rust coding & verification (30 runs, `cargo test` + `clippy` + hidden spec test)

Two real Rust bugs (SQLite internal table filter + 64 KiB UTF-8 char-boundary truncation), independently verified post-run with `cargo test`, `cargo clippy --all-targets -- -D warnings`, a hidden specification test, and a new `#[test]` in `git diff`:

| Model & runs | Engram v1.4 (`brief`) | Written handoff | Start from scratch | Engram vs Scratch |
| --- | --- | --- | --- | --- |
| **DeepSeek v4.1 Flash** (`pi`, 12 runs) | **171,395 tok · 68.7 s (`4/4`)** | 381,315 tok · 114.2 s (`4/4`) | 370,566 tok · 94.3 s (`4/4`) | **−54% tok · 1.4× faster** |
| **Qwen 4 Max** (`pi`, 12 runs) | **212,141 tok · 136.5 s (`3/4`)** | 237,265 tok · 160.3 s (`4/4`) | 421,073 tok · 197.5 s (`2/4`) | **−50% tok · 1.4× faster** |
| **Gemini 4 Neon Medium** (`agy`, 6 runs) | **294,481 tok · 104.0 s (`2/2`)** | 404,913 tok · 133.8 s (`2/2`) | 310,921 tok* · 140.8 s (`1/2`) | **2/2 pass vs 1/2 · 1.4× faster** |

- **Indexing & command latency (`v1.4.0`):** `5.88 s` first index (empty cache), `0.47 s` median repeat index (unchanged checkout), `31.0 ms` median `engram brief --story ID`.
- **Honest scope note:** On static read-only tasks with no drift (original `v1.0` baseline: `14,812` handoff vs `25,060` Engram vs `230,617` scratch), a fresh written handoff can still be cheaper. On end-to-end coding, written handoffs passed `10/10` (at +12% to +122% higher token cost), Engram v1.4 passed `9/10` (1 timeout on Qwen 4 UTF-8), and starting from scratch passed `7/10` (3 timeouts).

### 3. `v1.4.0` → `v1.5.0` (192 isolated runs, DeepSeek v4.1 Flash + Qwen 4 Max, 2026-11-30)

| Task type (median prompt tokens · passes) | Start from scratch | Written handoff | `v1.4.0` | `v1.5.0` |
| --- | ---: | ---: | ---: | ---: |
| Resume a task | 22.7k · 16/18 | 22.8k · 17/18 | 13.7k · 17/18 | **11.3k · 18/18** |
| Find code | 15.8k · 24/24 | n/a | 65.1k · 24/24 | **13.2k · 24/24** |
| Fix a bug | 347k · 11/12 | 252k · 10/12 | 201k · 12/12 | 195k · 10/12 |

`v1.5.0` mostly fixes code search: 4.9× fewer tokens than `v1.4.0`, about even with plain search. Bug fixing did not improve; every failure there was a 240 s timeout. Details and limits: [§11 of the report](docs/BENCHMARK-REPORT.md).

Explore both interactive suites (read-only + end-to-end coding) and Pareto frontiers at [engram.erzago.duckdns.org/#benchmarks](https://engram.erzago.duckdns.org/#benchmarks) or read the complete logs in [docs/BENCHMARK-REPORT.md](docs/BENCHMARK-REPORT.md).

---

## Upgrading from 1.5

1.6 answers `migration_required` until you run `engram admin migrate --backup-dir <dir>` once per project (ledger schema v6). `<dir>` must be owner-only (`chmod 700`). Then run `engram admin index --all` in each worktree. A 1.5 binary refuses a v6 ledger.

To go back to 1.5, stop every engram client. On Linux the ledger is `~/.local/share/engram/projects/<key>/engram.db`, and `~/.local/share/engram/roots.json` maps each root to its key. Move `engram.db`, `engram.db-wal` and `engram.db-shm` aside, copy the `pre-migrate-*.db` in as `engram.db`, reinstall 1.5 and run `engram admin check`. Do not use `restore` for this. Writes made after the migration are lost.

[adapters/README.md](adapters/README.md) covers the Claude Code, Pi, Antigravity and Grok Build adapters and MCP write access. [docs/AGENTS-SNIPPET.md](docs/AGENTS-SNIPPET.md) is a short block to paste into a project’s `AGENTS.md`.

---

## Commands

| Verb | What it does |
| --- | --- |
| `brief` | Dirty-tree summary. `brief "task"` gathers symbols, memories and a test (`--commits`). `--story ID` delegates, `--resume` resumes, `--format md` prints Markdown. |
| `recall` | Verified symbol search (`--path`, `--graph`, `--body`). `--memories` searches the ledger. |
| `remember` | Saves one memory: `--kind` (including `dead-end`), `--evidence`, `--anchor`, `--predicate`. `--id` with `--outcome` records whether it helped. |
| `handoff` | Reads checkpoints. `handoff save` writes one (`--auto`, `--supersede-latest`); `handoff resolve ID` closes one. |
| `ticket` | `ready`, `show`, `new`, `set`, `link`, `unlink`. |
| `admin` | Maintenance (`engram admin` lists it) and the operator commands below. |

Every v1.0–1.5 spelling (`boot`, `resume`, `memory-search`, `outline`, `commit`, `claim`, …) still works as a hidden alias with identical output. `init` and `mcp` are listed by `engram admin`; `engram init` and `engram mcp` are the same hidden aliases. `engram match --path <file>` (memories for one file) and `engram impact <path>...` (suggested test commands) serve hooks and tools. engram never runs the commands `impact` prints; running one runs repository code, like any test run.

A dirty-tree `brief` reads changes only in ignored, excluded or secret-named files as clean. File discovery has a 50 ms deadline, so a loaded machine can report `truncated`. The dirty probe stops at 64 MiB of hashing or 2 s.

### Operator commands and settings

`engram admin policy show|set`, `pin <id> [--off]`, `review`, `promote <id>...`, `reject <id>...`, `capture` and `quirk list|add|remove` (each has `--help`). `policy set`, `pin`, `promote`, `reject`, `quirk add` and `quirk remove` ask you to type the first 8 hex characters of the project ID on a terminal. This is a speed bump, not a security boundary.

| Setting | Default | Effect |
| --- | --- | --- |
| `agentWrites` | `legacy` | `provisional`: agent memories become expiring drafts and agents cannot change confirmed ones. |
| `pinPolicy` | `open` | `owner`: only operator commands change pins. |
| `sessionWriteCap` | `0` (off) | Most distinct memories one session may write (up to 1,000). |
| `bootAgentRows` | `0` (off) | Cap on unpinned agent-written rows in boot (up to 50). |
| `draftTtlDays` | `14` | Draft lifetime, 1 to 365 days. |
| `machineQuirks` | `off` | `on`: `brief` and `match` carry the owner’s machine quirks. |

`admin rollback` has no operator channel. If a rollback would change confirmed memories under `provisional`, or pins under `owner`, switch the policy back first.

### Environment switches

| Variable | Effect |
| --- | --- |
| `ENGRAM_AUTO_INIT` | `on`: the context and Antigravity adapters register an eligible Git repository. `off`: `engram admin init --auto` skips. |
| `ENGRAM_HANDOFF_START` | `on`: the Claude Code boot block only points to the whole-handoff block. `off`: no whole-handoff block. |
| `ENGRAM_MATCH` | `off`: no per-file notes (Antigravity also skips auto-init). |
| `ENGRAM_AUTO_CHECKPOINT` | `off`: no checkpoint at session end. Otherwise the registered hooks save one, **also without `ENGRAM_STORY`**. |
| `ENGRAM_CMDLOG` | `on`: local, content-free logs of commands and hook runs. |

`ENGRAM_CONTEXT=off` and `ENGRAM_STORY` (leases) are described in [adapters/README.md](adapters/README.md).

---

## What we want to build next

What started as a weekend experiment to stop agents from forgetting yesterday’s decisions is now our daily memory layer:

- **Shipped (`v1.0` → `v1.6`):** Merkle-verified SQLite ledger, cooling boot packets, fenced multi-agent leases, `gix` + `tree-sitter` live symbol index, `engram resume` drift & check staleness, path-scoped invariants (`scopePaths`), `engram brief` subagent packets, MCP that works with current clients, a session-start context hook, Claude Code handoffs saved as checkpoints, sub-word symbol search, reads from a read-only data directory, a live telemetry showcase, and in 1.6 task-shaped briefs, opt-in provisional agent writes, per-file notes, auto checkpoints, auto-init and a ledger-backed ticket verb.
- **Next:**
  - **Explicit cross-repo links** — declare concrete contracts between repositories (*"this client depends on that API schema"*) while keeping each repo’s ledger and permissions independent.
  - **Executable proof hooks** — tie verification records directly to commands, exit codes, and platform matrices (`Linux pass, Windows untested`) so stale checks surface automatically.
  - **Native Windows & macOS runtime verification** — close the remaining untested platform edge cases on real hardware.
  - **Richer multi-harness orchestration** — tighter adapters for parallel workers sharing one ledger across branches and models.

<details>
<summary><code>HEAD -> ?</code> · <em>After that…</em></summary>

> First we taught coding agents how to remember. Then we taught them how to notice when reality drifted behind their back.  
> **Who knows what we will do after.** *(Probably still in Rust, still local-first, and still allergic to unnecessary daemons.)*

</details>

---

## License

Engram is dual-licensed under your choice of:

- the MIT license ([LICENSE-MIT](LICENSE-MIT))
- the Apache License, Version 2.0 ([LICENSE-APACHE](LICENSE-APACHE))

Copyright 2026 Claudiu Tancau / trykA. The `license` field in `Cargo.toml` is `MIT OR Apache-2.0`.

---

[Live Showcase](https://engram.erzago.duckdns.org/) · [Architecture](docs/ARCHITECTURE.md) · [Benchmark Report](docs/BENCHMARK-REPORT.md) · [Roadmap](docs/ROADMAP.md) · [License](#license) · [Original RECON notes](docs/archive/recon/README.md)
