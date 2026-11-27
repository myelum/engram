<!-- Graphics are generated: uv run tools/readme_art/build.py --fonts <folder> -->

# <picture><source media="(prefers-color-scheme: dark)" srcset="assets/readme/hero-dark.svg"><img src="assets/readme/hero-light.svg" alt="engram. Pick up where the last agent stopped. Example memories cool over 120 days: their words grow thinner, and those below heat 32 stop reaching the next session." width="100%"></picture>

**Local project memory for coding agents.** Start a new session in a different harness and pick up the same story: what was decided, who’s working on it, and where the relevant code lives now.

One Rust binary. Back up the project ledger (`engram.db`); rebuild each worktree’s code index (`cache.db`) from source. No account, cloud service, or background daemon required.

**v1.0 architecture frozen** · Ready for implementation; no release to install yet. [Read the design](docs/ARCHITECTURE.md)

## A handoff, without the transcript

Pi found a bug: an editor can change a file without changing its size or modification time. It recorded the decision to verify the bytes. Tomorrow, Codex gets story `S42`: write the regression test. It needs the decision and the current function, not yesterday’s conversation.

```sh
engram boot --story S42
engram recall verify_blob
```

`boot` reads a **snapshot**. `recall` checks the **working file** before returning a line range. Roll back the decision and you can still find today’s function. Rename the function and you don’t lose the decision.

<details>
<summary><strong>Inside the boot packet</strong> · example JSON CLI response</summary>

```json
{
  "v": 1,
  "ok": true,
  "data": {
    "snapshot": "7d1424093163d5ac5fe49ee4e6e6fea22e35db28f769a42a6db542a36d49be81",
    "asOf": "2026-11-26T12:00:00Z",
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

Illustrative data, formatted for reading. The v1 contract uses compact JSON for both CLI and stdio MCP. The `cl100k_base` reference-token budget includes the envelope, not just the text inside `hot`.

</details>

## What survives a session

### Decisions, with history

Each commit names its parent. Rollback appends a new snapshot rather than erasing the intervening work. Search the decisions at a particular snapshot, or let `boot` select recent, relevant entries.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/history-dark.svg">
  <img src="assets/readme/history-light.svg" alt="Snapshots A, B and C, then R. Rolling back to A adds R, which restores what was known at A. Nothing is erased and the files stay at version 3." width="100%">
</picture>

### Memories that cool

Not everything stays worth reading. Each kind of memory loses half its heat on its own schedule, and `boot` leaves out anything below 32. Cooling changes what gets sent, never what is stored: `memory_search` still finds it. Pinned constraints never cool, and they are always in the packet.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/cooling-dark.svg">
  <img src="assets/readme/cooling-light.svg" alt="Heat over 120 days. A file pointer halves every 2 days, an open blocker every 7, a finding every 14, a decision every 30 and an invariant every 90. A pinned memory never cools." width="100%">
</picture>

### Stories, with dependencies

`ready` answers *what is unblocked?* A live claim answers *who is working on it?* A claim survives the end of a turn while an agent waits for your reply. The agent can hand it off explicitly or release it when the session ends. If heartbeats stop, the lease expires without marking the story done. Use `claims` for current holders and `activity` for transitions.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/claims-dark.svg">
  <img src="assets/readme/claims-light.svg" alt="An agent claims story S42 with fence 81 and dies. Ninety seconds after its last heartbeat the claim is stale. A second agent claims it with fence 94, and the first agent's late release is refused." width="100%">
</picture>

### Code, by reference

Tree-sitter extracts declarations; SQLite FTS5 makes them searchable. Results point to a path, signature, blob and line span instead of dumping a file. If engram can’t verify a hit against the working bytes, it omits it and reports incomplete coverage.

### One contract for every harness

Claude Code, Codex, Pi, Gemini and CI use the same **JSON CLI or stdio MCP contract**. Linked worktrees share project decisions and tickets across branches; `boot --story` or `--epic` narrows the handoff. Each worktree indexes only its own files. The headless v1.0 targets Linux, Windows and macOS.

## What would count as a win?

The design target is **about 420 tokens to resume correctly**, versus **about 14,000 for a conventional handoff**. Neither figure is a measured result.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/target-dark.svg">
  <img src="assets/readme/target-light.svg" alt="Hypothesis, not measured: about 14,000 tokens for a normal handoff, about 420 with engram, drawn to scale." width="100%">
</picture>

A small first reply doesn’t prove anything if the agent spends the next ten calls recovering missing context. Using checkpoints from Navo and the rest of the suite, the benchmark counts those reads, the cost of creating and maintaining memory, and whether the resulting change passes the same acceptance tests. It compares a normal handoff, unaided rediscovery, and direct engram retrieval. Only sanitized numeric counters may be published, never code, paths or secrets. [Read the benchmark protocol →](docs/ARCHITECTURE.md#benchmark-test-the-resume-claim-separately-from-the-cost-claim)

## Build sequence

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/road-dark.svg">
  <img src="assets/readme/road-light.svg" alt="Four stops: v0.1 Remember, v0.2 Coordinate, v0.3 Locate, v1.0 Hand off. All are drawn cold because none is built." width="100%">
</picture>

1. **v0.1 · Remember.** Append-only snapshots, rollback, decay and bounded boot packets.
2. **v0.2 · Coordinate.** Epics, stories, cycle rejection and the ready queue.
3. **v0.3 · Locate.** Verified symbol outlines. Target: a warm refresh of a file ≤64 KiB in **under 50 ms at p95** on the owner’s Linux NVMe host with 2–4 agents. Report cold CLI latency separately.
4. **v1.0 · Hand off.** Headless CLI and stdio MCP for memory, tickets and activity. A separate web UI follows after v1, using the same read APIs.

[Architecture and trade-offs](docs/ARCHITECTURE.md) · [Roadmap](docs/ROADMAP.md) · [Original Project RECON notes](docs/archive/recon/README.md)
