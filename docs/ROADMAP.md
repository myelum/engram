# engram roadmap

> Pick up where the last agent stopped: what was decided, who is working on what, and where the code is now.

Stage: **Ready to build** · target **v1.0** · Architecture frozen on 27 November 2026. No code released yet.

Source of truth: the Engram page of the suite roadmap (`roadmaps/data/products/engram.json`), updated 27 November 2026. This file mirrors it; [ARCHITECTURE.md](ARCHITECTURE.md) is the specification.

One Rust program keeps a project's memory in SQLite on your own machine. Decisions and tickets live in a ledger that is only appended to. Each worktree has its own code index that can be thrown away and rebuilt. Agents read it through a JSON command line or MCP, and every reply has a size limit.

## v0.1 · Wave 6.1: Remember

**Done when:** Snapshots survive rollback and crash tests, and boot returns the same bytes for the same snapshot and time.

### A ledger that only appends

Every commit names its parent and the head it expected. Rollback appends a new snapshot that points back, so nothing in between is lost.

- **Store · engram.db, checked on every open**: Write-ahead log, full sync, integrity check before any read
- **CLI · commit, rollback, history and diff**: A retried request gets its first receipt back
- **Search · memory_search at any snapshot**: Finds what the agents knew then
- **Operator · init, status, check, backup, restore and migrate**: Restore only into a fresh place

### Heat and the boot packet

Entries cool by kind and pins never cool. boot packs the pins, then your story, then the warmest entries, inside a hard limit.

- **CLI · boot and decay**: Same snapshot and time, same answer
- **Budget · Exact token counting**: A pinned set that cannot fit is refused when it is written

## v0.2 · Wave 6.2: Coordinate

**Done when:** Cycles are refused when written, ready returns only unblocked work, and two agents can never hold the same story.

### Epics, stories and the ready queue

Stories say what they require. ready answers what can be picked up now.

- **CLI · ready**: Unblocked stories, highest priority first
- **Rules · todo, doing and done with prerequisites**: Done needs acceptance notes; reopening blocks what depends on it
- **Guard · No cycles, self-edges or missing ends**
- **Limit · Explanations walk at most two steps and 64 stories**

### Live claims and activity

A claim says who is on a story right now. It stays while an agent waits for your answer and expires when heartbeats stop.

- **CLI · claim, heartbeat, release, claims and activity**
- **Fence · A late release cannot clear the next holder**
- **Lease · 90 seconds with a timer, 600 seconds with event hooks**

## v0.3 · Wave 6.3: Locate

**Done when:** No stale line range is ever returned, and a warm refresh of one changed file up to 64 KiB stays under 50 ms for 95 in 100 on the reference Linux machine.

### Code outlines in a rebuildable cache

Declarations from Rust, TypeScript, JavaScript, Python and SQL, parsed with tree-sitter into each worktree's cache.db.

- **CLI · recall, outline and index**
- **Search · Full-text search over names and signatures**
- **Cache · At most 256 MiB, oldest files evicted first**

### Verified before it is returned

The working file is hashed for every hit. A file that changed, vanished or timed out yields no old lines.

- **Check · Content hash of the file as it is now**
- **Honest · Partial coverage is reported, never a false “not found”**
- **Secrets · Credential-like text is refused before it is stored**

## v1.0 · Wave 6.4: Hand off

**Done when:** The same requests give the same answers over the command line and MCP on Windows, macOS and Linux, and work saved from one harness resumes in another.

### JSON command line and stdio MCP

One request, two transports, the same answer. MCP is read-only unless you allow writes. A separate web page can follow after v1.0 on the same reads.

- **MCP · One small tool for each enabled operation**
- **Three systems · Conformance on Windows, macOS and Linux**
- **Hooks · Optional lifecycle adapters for harnesses**

### Prove the resume claim

The target is about 420 tokens to resume correctly instead of about 14,000. Neither number has been measured.

- **Arm A · A normal handoff**
- **Arm B · Rediscovering from the repository**
- **Arm C · Direct engram reads**
- **Arm D · An optional helper model on the same database**
