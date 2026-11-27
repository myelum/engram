# engram roadmap

> One local Rust + SQLite brain for every AI harness. Versioned snapshots, hotness decay, structured epics, and instant L2 code recall.

Stage: **Architecture** · target **v1.0** · Wave 6 architecture locked, 26 November 2026.

Source of truth: the Engram page of the suite roadmap (`roadmaps/data/products/engram.json`). This file mirrors it.

## v0.1 · Wave 6.1: Versioned Session Snapshots & Hotness Decay

**Done when:** Append-only SQLite WAL snapshots pass corruption-free rollback tests and PRAGMA quick_check; engram boot + engram decay emit deterministic bounded JSON under 500 tokens.

### Append-Only Snapshot Store & WAL Integrity

Versioned session commits stored in a single local SQLite WAL database via rusqlite. Every write is append-only with parent snapshot hashes, instant rollback to any prior commit, and automated PRAGMA quick_check verification on open.

- **Core · Append-only snapshot ledger**: Immutable session checkpoints with atomic WAL commits and zero in-place overwrites
- **Safety · Instant rollback & quick_check**: Restore any snapshot revision in milliseconds with integrity verification on startup

### Hotness Decay & Bounded Context Boot

Time-weighted hotness scores promote active decisions, open blockers, and recently touched files while cold entries gracefully decay out of the hot window.

- **CLI · engram boot & engram decay**: Exponential recency decay with pinned invariants and hard token budget caps

## v0.2 · Wave 6.2: Structured Ticketing: Epics, Stories & Dependency Graph

**Done when:** Epics, stories, and blocker edges enforce cycle-free DAG invariants; engram ready returns unblocked work using bounded depth-2 traversal with a strict byte cap.

### Epics, Stories & Unblocked Ready Queue

First-class structured tickets stored alongside session memory so agents query the exact next unblocked story instead of scanning sprawling markdown checklists.

- **CLI · engram ready & status transitions**: Topological selection of unblocked stories with explicit owner and acceptance notes

### Bounded Graph Traversal & Cycle Rejection

Dependency edges are validated at write time to reject cycles and traversed at read time with a visited set, max_depth=2 limit, and hard payload byte cap.

- **Guard · Visited set + max_depth=2**: Guaranteed termination and predictable token cost even on dense dependency graphs

## v0.3 · Wave 6.3: L2 Code Cache: tree-sitter, FTS5 & blob SHA Invalidation

**Done when:** tree-sitter extracts symbol signatures and line spans into SQLite FTS5; Git blob SHA diffs invalidate and re-index changed files in under 50 ms with zero stale recall.

### tree-sitter Symbol Index & FTS5 BM25 Recall

Parse Rust, TypeScript, Python, and SQL files into compact symbol outlines (functions, structs, traits, call sites, and exact line ranges) searchable via SQLite FTS5.

- **FTS5 · engram recall symbol search**: Returns exact file paths, signatures, and line spans instead of dumping full files

### Git blob SHA Auto-Invalidation (< 50 ms)

Every cached file entry records its Git blob SHA and mtime fingerprint. On query, modified files are detected and re-parsed incrementally so stale lines are never served.

- **Cache · Incremental blob SHA diffing**: Sub-50 ms re-index on dirty worktrees while untouched files stay warm in SQLite

## v1.0 · Wave 6.4: Multi-Harness CLI/MCP Bridge & Visual Kanban/Graph Board

**Done when:** Any AI coding harness connects over CLI or local MCP with bounded responses; the local board renders live epics, hotness heat, and snapshot timelines on Windows, macOS, and Linux.

### Multi-Harness CLI & Safe Local MCP Bridge

Zero-lock-in JSON CLI and local stdio MCP server exposing boot, recall, decay, ready, and snapshot commit tools with strict output ceilings across every AI coding harness.

- **MCP · Stdio MCP bridge & JSON CLI**: Shared local SQLite brain across terminal agents, editor extensions, and CI runners

### Visual Kanban, Dependency Graph & Snapshot Timeline

Lightweight local visual board for inspecting epic columns, dependency edges, memory hotness decay curves, and snapshot diffs across Windows, macOS, and Linux.

- **3-OS · Kanban, DAG & timeline inspector**: Inspect agent memory health, roll back snapshots, and review unblocked stories visually
