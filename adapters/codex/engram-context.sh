#!/usr/bin/env bash
# Opt-in Codex 0.172.0 SessionStart context hook: injects a bounded, read-only engram boot packet.
# Thin wrapper; rendering and failure handling live in `adapters/lib/engram-context.sh`.
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
lib="$script_dir/../lib/engram-context.sh"
if [[ ! -r "$lib" ]]; then
  printf '{}\n'
  exit 0
fi
exec bash "$lib"
