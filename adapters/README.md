# Engram Harness Adapters (Opt-In)

Thin, vendor-isolated lifecycle adapters implementing `docs/ARCHITECTURE.md` ("Lifecycle adapters"):

- **`claude-code/engram-hook.sh`** — Event-mode (`600s` TTL) hook for `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop`, `StopFailure`, and `SessionEnd`.
- **`codex/engram-hook.sh`** — Event-mode (`600s` TTL) hook for `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop`, `Interrupt`, and `SessionEnd`.
- **`pi/engram-lease.ts`** — Pi user extension using timer mode (`90s` TTL, `20s` in-process heartbeat timer) across `session_start`, `agent_start`, `turn_end`, `tool_result`, `model_select`, and `session_shutdown`.

## Opt-In Usage

All adapters are **strict no-ops** unless `ENGRAM_STORY` is explicitly exported by the operator or orchestrator:

```sh
ENGRAM_STORY=S42 claude
ENGRAM_STORY=S42 codex
ENGRAM_STORY=S42 pi
```

Optional overrides:
- `ENGRAM_ROOT` — Explicit registered worktree root (defaults to hook `cwd`).
- `ENGRAM_BIN` — Path to the `engram` binary (defaults to `engram` on `$PATH`).

## Per-Project MCP Setup

Because `engram mcp` binds to one registered root (`engram init`), configure MCP per project (`.mcp.json` or `claude mcp add` / `codex mcp add`) rather than globally across unregistered directories:

```json
{
  "mcpServers": {
    "engram": {
      "command": "engram",
      "args": ["mcp", "--root", "/path/to/repo", "--allow-cache-refresh"]
    }
  }
}
```

Add `--allow-write` only when you want the model to mutate the ledger/leases over MCP; omit it for read-only reviewers and scouts.

## Verification

```sh
shellcheck -x adapters/claude-code/engram-hook.sh adapters/codex/engram-hook.sh adapters/test-adapters.sh
./adapters/test-adapters.sh
```
