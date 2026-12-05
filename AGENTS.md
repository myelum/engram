# engram — Project Agent Instructions

Specification: `docs/ARCHITECTURE.md` (frozen for v1.0). All wire contracts, hash preimages, decay
math, lease invariants, L2 freshness rules, and budget packing rules are governed by it.

## Architecture boundaries

- `src/contract/` — Wire schemas (`RequestV1`, envelopes, error/exit codes), duplicate-key-rejecting
  JSON parser, RFC 8785 canonical JSON, secret screening, `cl100k_base` budget packer, cursors.
- `src/core/` — Pure domain logic (`ledger`, `heat`, `tickets`, `activity`). Zero SQL, filesystem,
  harness names, or system clock access.
- `src/store/` — SQLite `engram.db` (authoritative ledger, checked on every open) and per-worktree
  `cache.db` (disposable L2 index, separate connection/transaction, never `ATTACH`).
- `src/source/` — Root-confined handles, OS directory-entry `pathKey`, `gix` metadata/blob hashing,
  compiled-in tree-sitter grammars, bounded discovery with watermark.
- `src/app/` — Single `RequestV1` dispatcher with injected store, source reader, and clock.
- `src/transport/` — Thin CLI and stdio MCP (`2025-06-18`) decoding into `RequestV1`.
- `adapters/` — Thin optional harness adapters (Claude Code, Pi, Antigravity, Grok Build). Codex is CLI and MCP only. Zero vendor types in Rust.

## Quality gate

Run before every commit or merge:

```sh
cargo fmt --all -- --check
cargo clippy --all-targets -- -D warnings
cargo nextest run
cargo deny check
```

## File size exceptions

None currently recorded. Keep product modules ≤ 450 lines (hard 600); inline `#[cfg(test)]` modules
do not count toward the limit.
