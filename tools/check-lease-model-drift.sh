#!/usr/bin/env bash
# Require model, replay or documented coverage review when mapped lease code changes.
set -euo pipefail

if [[ $# != 2 ]]; then
  printf 'Usage: bash tools/check-lease-model-drift.sh BASE HEAD\n' >&2
  exit 2
fi
base_head="$(git rev-parse --verify --end-of-options "$1^{commit}")"
head="$(git rev-parse --verify --end-of-options "$2^{commit}")"
base="$(git merge-base "$base_head" "$head")"
changed="$(git diff --name-only --no-renames "$base" "$head" -- \
  src/core/activity.rs src/store/activity_store.rs src/store/activity_read.rs \
  src/store/claim_rules.rs src/store/ledger.rs src/store/ledger_tx.rs src/store/migrations.rs)"
if [[ -n "$changed" ]]; then
  review="$(git diff --name-only --diff-filter=AM --no-renames "$base" "$head" -- \
    tests/v17_lease_common/mod.rs tests/conformance_v17_lease_model.rs \
    tests/conformance_v17_lease_sqlite.rs docs/V17-INVARIANTS.md)"
  if [[ -z "$review" ]]; then
    printf 'Lease model review missing for:\n%s\n' "$changed" >&2
    printf 'Update the model or replay, or explain why coverage is unchanged in docs/V17-INVARIANTS.md.\n' >&2
    exit 1
  fi
fi
printf 'Lease model review check passed.\n'
