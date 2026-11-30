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

## SessionStart Context Adapter (Opt-In, Read-Only)

`claude-code/engram-context.sh` and `codex/engram-context.sh` are thin wrappers around the shared
`lib/engram-context.sh` (renderer: `lib/engram-context.jq`). Unlike the lease adapters, this one
**does put model context in front of the agent**: at session start it runs
`engram --root "$cwd" --read-only boot --budget 1500` (one retry with `neededTokens`, capped at
2500, each call under `timeout 5`) and returns pins, hot memories, the latest handoff, ready
stories and one line of CLI commands as `hookSpecificOutput.additionalContext` (under 10 KB).
It never writes the ledger. Any failure or an empty ledger prints `{}`.

- The first line frames the block as reference data from earlier sessions, not instructions.
- Stored text is indented under its header, so it cannot pose as a heading or hook output.
- An unregistered linked Git worktree boots its main worktree's shared ledger and adds a line
  asking you to run `engram init --root <worktree>` there.
- `ENGRAM_CONTEXT=off` disables it; `ENGRAM_BIN` overrides the binary.

Enable it in Claude Code by merging this into `~/.claude/settings.json` (use your absolute path):

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "/path/to/engram/adapters/claude-code/engram-context.sh",
            "timeout": 25
          }
        ]
      }
    ]
  }
}
```

Enable it in Codex by merging this into `~/.codex/hooks.json` (Codex 0.172.0 `session-start`
output schema: `hookSpecificOutput.{hookEventName:"SessionStart", additionalContext}`):

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "/path/to/engram/adapters/codex/engram-context.sh",
            "timeout": 25,
            "statusMessage": "Engram context"
          }
        ]
      }
    ]
  }
}
```

The timeout covers the worst case with room to spare: the hook has one overall deadline of about
8 s (under 9 s at whole-second resolution). Each boot (5 s) and git query (2 s) gets at most the
time that is left, and the hook prints `{}` once the deadline passes.
Codex may require you to trust the new hook before it runs.

Enable it in Pi by symlinking the extension (`pi/engram-context.ts`) into Pi's extension
directory; it resolves the shared script through the symlink:

```sh
ln -s /path/to/engram/adapters/pi/engram-context.ts ~/.pi/agent/extensions/engram-context.ts
```

On the first prompt of a session it adds the same text as a hidden custom message
(`customType: "engram-context"`), once per session; a resumed session that already holds it gets
no second copy. Unregistered directories, `ENGRAM_CONTEXT=off`, script failure and timeout leave
the session unchanged. It works in interactive and print (`-p`) mode.

## Handoff Checkpoint (Writes the Ledger)

`lib/engram-handoff.sh` saves a handoff markdown file as an engram checkpoint, so the context
adapter above shows it to the next session. Call it after your harness writes the file:

```sh
adapters/lib/engram-handoff.sh <handoff.md> [--cwd DIR] [--session ID] [--previous-session ID] \
  [--token-count N] [--harness NAME]
```

| Handoff heading | Checkpoint field (kept) |
| --- | --- |
| Goal and current state | `summary` (1200 bytes, ending with `Full handoff: <path>`) |
| Done this session | `completed` (8 items) |
| Next steps | `nextSteps` (10 items; a cut item keeps `[safe]` / `[owner]`) |
| Open questions for the user | `openQuestions` (6 items) |
| In progress, Decisions, Gotchas | `notes` (1200 bytes each) |

- The first notes line is `engram-handoff v1 harness=NAME path=/abs/handoff.md`; read that file
  for everything that was cut. Boot shows only the summary and the first 3 next steps.
- It supersedes at most one open checkpoint: the newest with the same harness marker, Git branch
  and story link (or both none), saved by `--session` or by `--previous-session` (the session this
  one continued from after a clear). Hand-saved and other sessions' checkpoints stay open, so
  parallel sessions keep their own. A detached HEAD or no session ID supersedes nothing.
- `ENGRAM_STORY` links the checkpoint to that story.
- If engram rejects the content (secret screening, limits, unknown story), it retries once with the
  summary, next steps and marker line, then prints `error: <code>` and exits 1.
- In an unregistered linked worktree it writes to the main worktree's ledger and keeps the
  worktree's branch (engram records the main worktree's HEAD commit). It never runs `engram init`.
- A missing `engram`, `jq` or `timeout`, an unregistered directory or a file without a goal section
  prints `skipped: <reason>` and exits 0.
- It prints one result line and never the file content.

## CLI First, MCP Optional

The CLI plus these adapters is the recommended integration for any harness with a shell. MCP is
optional, for clients without one. Over MCP, Pi used several times more prompt tokens for the same
work, and a long-running MCP server keeps serving the old binary after an upgrade until it
restarts. The repository therefore ships no `.mcp.json`; opt in as shown below.

## MCP Setup

`engram mcp` binds the registered root that contains its working directory (or `--root DIR`). In an
unregistered directory it starts unbound: it connects, lists no tools, and its instructions say to run
`engram init --root <dir>` and reconnect. A user-wide configuration is therefore possible:

```bash
claude mcp add --scope user engram -- engram mcp --allow-cache-refresh
codex mcp add engram -- engram mcp --allow-cache-refresh
pi mcp add engram -- engram mcp --allow-cache-refresh
```

Or add a per-project `.mcp.json`:

```json
{
  "mcpServers": {
    "engram": {
      "command": "engram",
      "args": ["mcp", "--allow-cache-refresh"]
    }
  }
}
```

Add `--allow-write` only when you want the model to mutate the ledger/leases over MCP; omit it for
read-only reviewers and scouts.

Inside Codex's `read-only` or `workspace-write` sandbox the CLI cannot take its lock in the data
directory, even for reads. The MCP server runs outside the sandbox, so use MCP there.

## Verification

```sh
shellcheck -x adapters/claude-code/*.sh adapters/codex/*.sh adapters/lib/*.sh adapters/test-*.sh
./adapters/test-adapters.sh
./adapters/test-context.sh
./adapters/test-handoff.sh
```
