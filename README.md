<p align="center">
  <img src="assets/engram-banner.svg" alt="engram: one local brain for every AI coding harness" width="100%">
</p>

<p align="center">
  <img alt="Stage" src="https://img.shields.io/badge/stage-architecture-2fd4c4?style=flat-square&labelColor=0a1c1f">
  <img alt="Target" src="https://img.shields.io/badge/target-v1.0-2fd4c4?style=flat-square&labelColor=0a1c1f">
  <img alt="Rust" src="https://img.shields.io/badge/Rust-single_binary-2fd4c4?style=flat-square&logo=rust&logoColor=white&labelColor=0a1c1f">
  <img alt="SQLite" src="https://img.shields.io/badge/SQLite-WAL_%2B_FTS5-2fd4c4?style=flat-square&logo=sqlite&logoColor=white&labelColor=0a1c1f">
  <img alt="MCP" src="https://img.shields.io/badge/MCP-stdio_bridge-2fd4c4?style=flat-square&labelColor=0a1c1f">
  <img alt="OS" src="https://img.shields.io/badge/Windows_·_macOS_·_Linux-2fd4c4?style=flat-square&labelColor=0a1c1f">
</p>

<h3 align="center">Agents forget. <code>engram</code> remembers.</h3>

<p align="center">
  A single Rust binary and one SQLite file that give <b>any</b> AI coding harness a shared memory:<br>
  versioned session snapshots, hotness-ranked recall, dependency-aware tickets, and an L2 code cache<br>
  that never serves a stale line.
</p>

<p align="center">
  <a href="#-why">Why</a> ·
  <a href="#-how-it-works">How it works</a> ·
  <a href="#-the-four-engines">The four engines</a> ·
  <a href="#-a-session-with-engram">A session</a> ·
  <a href="#-roadmap">Roadmap</a> ·
  <a href="#-principles">Principles</a>
</p>

---

## ◆ Why

Every coding agent starts its session as a stranger to the repository it worked on yesterday.
It re-reads the handoff, re-greps the tree, re-discovers the constraint someone already found,
and spends a fifth of its context window just catching up. Then the window fills, the session
ends, and the next agent starts the same loop.

`engram` breaks the loop. In neuroscience an *engram* is the physical trace a memory leaves
behind. Here it is the trace your agents leave behind: what was decided, what is blocked, what
is hot, and exactly where in the code it lives.

<p align="center">
  <img src="assets/context-budget.svg" alt="Design target: ~14,000 tokens to resume today versus ~420 tokens with engram boot" width="100%">
</p>

## ◆ How it works

```mermaid
flowchart LR
    subgraph H["Any harness"]
        direction TB
        CC["Claude Code"]
        CX["Codex"]
        PI["Pi"]
        GM["Gemini / Antigravity"]
        CI["CI runners"]
    end

    H -- "JSON CLI" --> E
    H -- "stdio MCP" --> E

    subgraph E["engram (one Rust binary)"]
        direction TB
        S["Snapshot ledger<br/>append-only · rollback"]
        D["Hotness decay<br/>bounded boot context"]
        T["Tickets<br/>epics · stories · DAG"]
        L["L2 code cache<br/>tree-sitter · FTS5"]
    end

    E --> DB[("engram.db<br/>SQLite WAL + FTS5")]
    G["Git blob SHA"] -. "invalidates" .-> L
```

No server, no daemon you have to babysit, no cloud. One binary reads and writes one local
database file. Every harness talks to it the same way, so switching models or tools never
costs you the memory.

## ◆ The four engines

<table>
<tr>
<td width="50%" valign="top">

### 🧬 Snapshot ledger
Versioned session commits in SQLite WAL. Every write is **append-only** and carries its parent
snapshot hash. Roll back to any prior commit in milliseconds; `PRAGMA quick_check` verifies
integrity on every open.

</td>
<td width="50%" valign="top">

### 🔥 Hotness decay
Time-weighted scores promote active decisions, open blockers and recently touched files.
Cold entries fade out of the hot window, pinned invariants never do. `engram boot` returns
deterministic JSON under a **hard token cap**.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 🗂️ Structured tickets
Epics, stories and blocker edges live next to the memory. Cycles are rejected at write time.
`engram ready` returns the next **unblocked** story through a bounded depth-2 traversal, not a
scan of a sprawling markdown checklist.

</td>
<td width="50%" valign="top">

### ⚡ L2 code cache
tree-sitter turns Rust, TypeScript, Python and SQL into symbol outlines with exact line spans,
searchable through FTS5 BM25. Each file is fingerprinted by **Git blob SHA**: a changed file is
re-indexed in under 50 ms, so recall never returns a stale line.

</td>
</tr>
</table>

| | Target | How |
| :-- | :-- | :-- |
| **Storage** | one local file | rusqlite · WAL · FTS5 |
| **Invalidation** | < 50 ms, zero stale lines | Git blob SHA + mtime fingerprint |
| **Resume context** | ~420 tokens | hotness ranking + byte-capped JSON |
| **Graph guard** | depth ≤ 2 | visited set + strict payload cap |

## ◆ A session with engram

> The commands below are the **target interface** from the architecture, not a shipped build.

```console
$ engram boot --budget 500
{
  "snapshot": "s-0193 ← s-0192",
  "hot": [
    { "kind": "decision", "id": "D17", "text": "Recall returns spans, never whole files", "heat": 0.94 },
    { "kind": "blocker",  "id": "B4",  "text": "FTS5 tokenizer splits snake_case wrong",   "heat": 0.81 },
    { "kind": "file",     "path": "src/recall/rank.rs",                                    "heat": 0.77 }
  ],
  "ready": [{ "story": "#42", "title": "Cycle rejection on edge insert", "epic": "Tickets" }],
  "tokens": 412
}

$ engram recall "rank by hotness"
src/recall/rank.rs:88-121   fn rank_hot(entries: &[Entry], now: Instant) -> Vec<Ranked>
src/decay.rs:14-39          fn half_life(kind: Kind) -> Duration

$ engram commit -m "B4 fixed: unicode61 with tokenchars '_'"
s-0194 ← s-0193 · quick_check ok
```

## ◆ Roadmap

| Phase | Milestone | Done when |
| :-- | :-- | :-- |
| **v0.1** | Versioned snapshots & hotness decay | WAL snapshots pass rollback and `quick_check` tests; `engram boot` and `engram decay` emit deterministic JSON under 500 tokens. |
| **v0.2** | Epics, stories & dependency DAG | Cycle-free DAG enforced; `engram ready` returns unblocked work through depth-2 traversal with a byte cap. |
| **v0.3** | L2 code cache | tree-sitter symbols in FTS5; Git blob SHA diffs re-index changed files in under 50 ms with zero stale recall. |
| **v1.0** | Multi-harness bridge & visual board | Any harness connects over JSON CLI or stdio MCP with bounded responses; a local board shows epics, heat and snapshot timelines on Windows, macOS and Linux. |

The full phase breakdown lives in [`docs/ROADMAP.md`](docs/ROADMAP.md).

## ◆ Principles

- **Harness-agnostic.** No vendor owns the memory. Claude, Codex, Pi, Gemini and CI read the same
  file through the same contract.
- **Local-first.** One binary, one SQLite file, nothing leaves the machine.
- **Bounded by design.** Every response has a token or byte ceiling. Memory that floods the
  context window is a bug.
- **Append-only truth.** Nothing is overwritten in place. Every state has a parent and a way back.
- **Never stale.** Code recall is keyed to Git blob SHAs, not to hope.
- **Measured, not assumed.** Memory has a cost too. Benchmarks compare runs with and without
  `engram`, building costs included.

## ◆ Lineage

`engram` was born as **Project RECON** (Retrieval Engine for Context, Organization & Navigation).
RECON asked the right question: how do agents stop rediscovering the same terrain? `engram` keeps
that question and replaces the answer with a smaller, sharper core. The original RECON
architecture notes stay in [`docs/archive/recon`](docs/archive/recon) for reference.

## ◆ Status

`engram` is in its **architecture phase**: the v1.0 architecture is locked as of 26 November 2026
and no code has shipped yet. Numbers on this page are design targets that the benchmark harness
must prove.

<p align="center"><sub>Built for agents that should remember what they learned yesterday.</sub></p>
