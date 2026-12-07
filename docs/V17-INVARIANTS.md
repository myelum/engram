# V17 invariants, defect census and executable properties

Status: A9/A11 working record at base `1227d16`. This file reports evidence, not a
release claim. Historical example tests are named as **regressions**, not as proofs.
A property enters the table only when it names a falsifiable domain and an oracle.

Coverage labels used below:

- **G** — a generated/explored V17 property at this base covers the named family, but
  only in the stated pure or real-SQLite domain. It is not a complete-defect proof.
- **E** — example-only: a named historical regression (or a normal unit example) passes,
  but there is no generated oracle for the family.
- **O** — open: no dedicated test or property found in this audit, or the remaining
  platform/crash/timing part is not modelled.
- **N** — not a behavioural defect change: docs, plans, tests, chores, or a feature whose
  subject merely matched the candidate regex.

## 1. Audit ledger

- `git rev-list 1227d16` = **277** commits: **261** non-merge + **16** merges.
- 76 Rust integration test files and 20 web `*.test.ts` files exist at this base.
- Candidate inventory: every non-merge subject containing a `fix|harden|regress` word
  gives **66 SHAs**. That set is deliberately broad and contains **12 N** entries
  (docs/plans/tests/chores/features), leaving **54 behavioural candidate SHAs**.
  §2a enumerates all 66; no claim is made that the 54 have complete coverage.
- Audit inputs: every non-merge subject/diff, merge parents, release commits
  (`3402557`, `b1fc01a`), issue-style tags (`FX*`, `GM*`, `AW*`, `RT*`), and tests
  added or changed by the fixing commit. First-pass command:
  `git log --no-merges --format='%H%x09%s'`, then per-SHA `git show --stat` and
  `git show --name-only`.
- A historical regression is **E** only by the named actual test at this SHA. A family is
  **G** only by one of the V17 files in §3. Everything else is **O**. A passing example
  test is never promoted to a generated property.

## 2. Defect census

### 2a. Candidate SHA inventory (all 66, grouped by family)

Rows list every SHA once. `E` means at least one historical regression/example test was
found; it does **not** mean every split in a bundled commit is covered.

| Family / observable defect | Candidate SHA(s) | Status |
| --- | --- | --- |
| Heat/lease/DAG hardening (bundled review) | `08d3b94` | E; G for pure fence/DAG subset; O crash/reopen, store clock sampling |
| Release bundle: stale prune, active filter, pin telemetry, L2 readiness | `b1fc01a` | E; O generated stale/prune family |
| Claim-health release-rate accounting | `d22eca4` | E (unit examples + `conformance_v13_ergo`); O generated percentage model |
| Round-2 cross-review (activity, ledger, source, transports) | `b51212e` | E; O broad generated coverage |
| Final Gemini audit findings / CLI UX | `991e3d4` | E; O generated CLI matrix |
| Paged-list retry hint below wire floor | `be58f62` | E; O finite hint oracle |
| Paged-list byte pruning on final/clipped pages | `bcacd5e` | E; O page generator |
| v1.2 review bundle: retry floors, truncated repack, cursor bound, migration rollback | `91b5950` | E; O cursor-bound/generated migration rollback |
| Source hardening: stat-skip, ignore cache, racy-git, subdir roots | `2ed19d7` | E; O general filesystem property |
| Recall candidate-verification deadline | `0b386c0` | O (deadline/platform evidence only) |
| Confined stat-skip and repository boundary walks | `f28d41c` | O (no dedicated regression named at this base) |
| Brief DAG/lease hardening rules | `b51212e`, `08d3b94` | E; G only for pure lease/DAG parts |
| Stale claim pruning / release-rate regression | `d22eca4`, `b1fc01a` | E; O exhaustive liveness model |
| Auto-save replay, literal cursor, non-UTF-8 root | `04034af` | E; O generated replay/cursor models |
| Stale-only page retry, unreadable HEAD, nested repo detection | `859f6b7` | E; O OS-freshness proof |
| Commit/path/branch Markdown inertness; hidden stale rows | `74d23de` | E; O general renderer property |
| Symbol/task Markdown inertness | `fb51600` | E; O general renderer property |
| Capture receipt under dedup; WAL sidecars on cache rebuild | `15073da` | E; O receipt/file-preservation model |
| Sidecar-blocked cache open; racy row rehash | `00bee01` | E; O general retry-count bound |
| Recall deadline on btrfs; watermark fencing | `4691235` | E; O platform/timing proof |
| CLI bare outline, story recall/outline, ticket aliases, read-only check | `3c15cf3` | E; O full alias matrix |
| Ticket invalid-transition details for lone owner/acceptance | `0fb6155` | E; O exhaustive error-shape model |
| Handoff stdin conflict, missing flag list, ready pagination | `3e2226e` | E; O generated flag matrix |
| Non-UTF-8 data dir and sidecars | `0bfe417` | E; O path-encoding property |
| Recall lone zero-hit word against path parts | `ad9d1f5` | E; O generated recall retry model |
| Private-storage refusal names the path | `e57c96b` | E; O general error-shape property |
| Impact runs package tests for non-test files | `631ca77` | E; O generated path classifier |
| Multi-word zero-hit search retries ORed terms | `4189b03` | E; O generated search retry model |
| Anchor write budget / truthful timeout | `71ab57f` | E; O deadline/platform proof |
| Adaptors: forced kill/timeouts; no event content in argv/log | `a464794`, `367f31f` | E (`367f31f`), O (`a464794`); O process schedule |
| Checkpoint supersede and linked worktrees | `461d43f` | O (no dedicated regression named here) |
| Cache WAL sidecars and unreadable-cache reporting | `2aa19bf` | E; O crash/reopen proof |
| Ledger WAL sidecars after writable closes | `fa651b5` | E; O crash/reopen proof |
| Read-only data-directory commands | `e1a7eac` | E; O permission/filesystem matrix |
| Context hook hardening and destructive rollback mark | `3fd7994` | E; O generated hook policy |
| Excludes loose matches unless a shown row is loose | `6a13e97` | E; O generated brief-match oracle |
| Dirty probe stays in root, skips nested repos, counts modes | `b608b1a` | E; O general filesystem property |
| Drafts excluded from story packets; inert images/raw HTML | `c3e34f9` | E; O general renderer property |
| MCP `_meta`, bad-frame request IDs, one-page list | `e3e9cac` | E; O generated protocol matrix |
| Nested worktrees not binding to/ingested by parent | `1b35b17` | E; O general roots property |
| Genesis staged `-wal`/`-shm` cleanup | `b597f81` | O (no dedicated regression named here) |
| Web redraw/focus/print/chart entrance | `fa344d3`, `41c1691`, `41cefbd` | E (web tests); O browser assertion |
| Web losses/tabs/contrast/wording | `e376610`, `304ddc3`, `5adb75f` | E (web tests) |
| Web benchmark release columns/plots/data | `566d3fd`, `bbf5177`, `17be4ee`, `df4283e`, `1212491`, `6081794` | E (web tests) |
| Web centered release figures / small-screen heat | `7826b4b`, `1bac6a3` | O (layout visual assertion) |
| Web board opening flip/AA | `9c56784` | E (web test) |
| Init fixture environment hygiene | `77d79cb` | N (test-only) |
| v1.6 docs/review records | `538b0f5` | N (docs) |
| Review/plan/decision logs | `23864cf`, `907bd5a`, `2383ec4` | N (plans) |
| Benchmark/comment documentation | `29de8d5` | N (docs) |
| CLI hint/alias feature (not a defect fix) | `27dbe5a` | N (feature; FR1 examples are E) |
| Test-only status/capture merge fixes | `effbf01`, `d5554f2` | N (test-only) |
| Drop Codex adapter | `d85f819` | N (removal) |
| Remember/request-id/health/lease feature bundle | `dd8bf59` | N (feature; lease slice E) |
| Stale server comment cleanup | `1227d16` | N (comment-only) |

Count check: the table contains all 66 candidate SHAs; 12 are N and 54 are behavioural
candidates. The previous audit's detailed split remains valid, but **G** applies only to
the explicit pure domains below, never to the whole bundled commit.

### 2b. Detail for bundled/complex defects

| SHA | Observable defect(s) | Existing actual test(s) at base | V17 status / open part |
| --- | --- | --- | --- |
| `be58f62` | Paged-list `BudgetTooSmall` hint below wire floors | `v12_paged_list_retry_hints_respect_wire_floors_through_dispatcher` | E; finite hint oracle O |
| `bcacd5e` | Byte pruning inexact on final/clipped pages | `v12_paged_list_exact_byte_boundaries_clipped_and_final_pages` | E; page generator O |
| `91b5950` | Retry floors; truncated repack; cursor bound; v2→v3 rollback | `v12_boot_retry_hints_respect_wire_floors_through_dispatcher`, `v12_byte_pruning_keeps_rich_list_and_boot_packing_fast`, `v12_handoff_near_limit_resolved_paginated_row_reads_within_server_max` | E; cursor/migration properties O |
| `08d3b94` | Lease clock sampled after expiry; memory restore last-touch; secret/budget shape; story transition; DAG/lease hardening | `heartbeat_samples_clock_inside_writer_lock_after_expiry`, `review_regressions_*`, `conformance_activity` | E for store/clock; G for pure lease/DAG; O crash/reopen |
| `04034af` | Auto-save replay after probing; literal cursor on all-stale page; non-UTF-8 root | `v16_fx8_auto_save_*`, `v16_fx8_relaxed_recall_*`, `v16_fx8_init_refuses_*` | E; generated replay/cursor O |
| `859f6b7` | Stale-only retry; unreadable HEAD; fake nested repo | `v16_fx8_task_brief_retries_*`, `v16_fx6_an_unreadable_head_*`, `v16_fx6_a_gitdir_file_*`, `v16_fx6_a_git_link_*` | E; OS freshness O |
| `74d23de` | Commit summaries/paths/branches inert; expired/superseded rows hidden | `v16_fx11_commit_summaries_are_inert`, `v16_fx11_paths_and_branch_names_are_inert`, `v16_fx11_story_packets_omit_*` | E; renderer property O |
| `fb51600` | Symbol signatures/names and task title became Markdown | `v16_fx12_symbol_signatures_are_inert`, `v16_fx12_task_text_and_dirty_symbol_names_are_inert` | E; renderer property O |
| `15073da` | Dedup receipt named wrong target; cache rebuild dropped WAL sidecars | `v16_capture_*` receipt/dedup tests | E; file-preservation model O |
| `00bee01` | Sidecar-blocked cache open; racy row rehashed forever | `v16_readonly_open_retries_*`, `v16_racy_unchanged_row_*`, `v16_same_size_same_second_edit_*` | E; retry bound O |
| `4691235` | Recall deadline on btrfs; watermark restamp fencing | `v16_discovery_pass_*`, `v16_watermark_restamps_*`, `v16_failing_restamp_*` | E; timing proof O |
| `b1fc01a` | Stale claim pruning; active filter; pin telemetry; L2 readiness | `v162_claims_active_filter_*`, `v162_cli_claims_active_*`, `v162_pin_budget_*`, `v162_l2_auto_index_*` | E; generated prune/liveness O |
| `3c15cf3` | Bare outline; `--story`; ticket aliases; read-only check/FTS | `bare_outline_returns_*`, `recall_and_outline_with_story_*`, `ticket_story_and_list_aliases_*`, `admin_check_under_read_only_*` | E; full alias matrix O |
| `3e2226e` | Stdin/supersede conflict; missing flag list; ready pagination | `v16_gm6_stdin_conflicts_*`, `v16_gm7_ticket_new_names_every_missing_story_flag`, `v16_gm9_ticket_ready_pages_and_filters` | E; generated flag matrix O |
| `d22eca4` | Claim health release rate counted revocations as clean | `src/core/activity.rs` inline status-health examples, `conformance_v13_ergo` | E; generated percentage model O |
| `54be10e` | Missing invalid-transition details for claims/beats/memories | `v16_invalid_transition_details_for_claims` | E |
| `0fb6155` | Ticket new dropped details for lone owner/acceptance | `v16_gm7_ticket_new_keeps_transition_details_*` | E |
| `fa344d3` | Redraw replayed chart entrance; focus moved; weak print test | `web/src/motion.test.ts`, `web/src/print.test.ts` | E web; browser assertion O |
| `41c1691` | Print missed charts/flashed; multiple tab stops | `web/src/motion.test.ts`, `web/src/print.test.ts`, page keyboard tests | E web; browser assertion O |
| `e376610` | Losses hidden; tab panels replaced instead of morphed | `web/src/page.test.ts` medians/tabs tests | E web |

## 3. Executable checks in the 1.7 candidate

`tests/conformance_v17_properties.rs` contains five heat/DAG checks and a generated envelope-budget check.

1. `v17_heat_bounds_and_monotonicity_cover_every_table_bin` — six kinds, every
   `DECAY_TABLE` bin `0..255` via `age=ceil(r*h/256)`, every minute through 16
   half-lives plus 1000 minutes; bounds, monotonicity, cutoff zero, pin heat, clock
   reversal.
2. `v17_outcome_scaling_is_bounded_and_monotone` — six ages × six kinds ×
   `used,ignored ∈ 0..8`; scaling bounded by base for each ignored count, monotone in used,
   invariants/pins unscaled.
3. `v17_dag_oracle_matches_ordered_graphs_through_four_nodes` — 75 graphs on 1–4 labeled nodes with edges from lower to higher labels,
   every Todo/Done assignment, all transition subsets for ≤3 nodes and satisfied transition
   sets for 4 nodes, against an independent least-fixpoint oracle.
4. `v17_dag_oracle_matches_generated_graphs_up_to_six_nodes` — 600 cases per size (5 and 6 nodes) from a fixed PRNG seed, arbitrary `todo/doing/done` and sampled transitions.
5. `v17_dag_oracle_rejects_every_cycle_through_three_nodes` — all 64 directed choices on
   three unordered pairs plus a self-edge; cycle iff `CycleDetected`, otherwise oracle
   parity.

`tests/conformance_v17_lease_model.rs` (1 pure state-machine test):

6. `v17_lease_oracle_explores_every_action_trace_to_depth_five` — explicit 15-action
   alphabet: claim A/B; beat next/replay/replay-with-changed-model/skip for A/B; tick;
   rewind; release A/B; rollback. Breadth-first exploration over every action from every
   reachable state, deduplicating identical states, with `MAX_DEPTH = 5` actions per
   trace. At every transition the independent model computes the outcome and next state
   **before** `observe_pure` calls `evaluate_claim_acquisition`, `evaluate_heartbeat`, or
   `validate_fenced_release`. Covered outcomes include fresh grant, expiry takeover,
   already-claimed, backward-clock freeze, beat advance/replay/mismatch/skip, release,
   lease-lost, and rollback epoch clearing. This is generated depth exploration, not a
   single hand-built row.

`tests/conformance_v17_lease_sqlite.rs` (1 real SQLite replay):

7. `v17_lease_sqlite_replays_three_feature_traces` — runs three generated feature traces
   through the real `AppDispatcher` and a temp `engram.db`: (a) beat + retry + blocked
   second holder + release/reclaim; (b) three ticks to exact expiry + takeover + old
   holder rejected + successor beats/releases; (c) claim + beat + rollback clears the
   lease/advances epoch + old fence rejected + new-epoch claim/beat/release. The oracle's
   expected result/state is compared after every action through externally observed
   `claim`/`heartbeat`/`release`/`rollback` responses and a `claims` read. This is three
   single traces over real SQLite, **not** the depth-five pure exploration.

`tests/conformance_v17_dag_sqlite.rs` (1 real SQLite replay):

8. `v17_sqlite_replays_the_minimal_blocked_chain_counterexample` — real dispatcher:
   `N2→N1→N0`, reopen `N0`, only `N0` is ready; closing `N0→N2` returns
   `cycle_detected` and leaves the head usable. This is one counterexample, not a
   generated DAG-over-SQLite proof.

### Release-specific checks

The generated `v17_if_fits_matches_exact_lf_measurement_for_generated_text_boundaries` compares the fast serializer with exact token and byte measurements across Unicode, escaping and compressible data. The oracle compares both thresholds directly and checks every accepted byte, including LF. A byte-only mutant first admitted a 14-token envelope at a 13-token limit. [Budget property](../tests/conformance_v17_properties.rs)

Story brief and resume tests omit memory and rule IDs at the byte and token floors, then retry with exactly the advertised pair. Additional CLI cases exercise task and dirty briefs and several paged read families. Review has a draft-filled regression for its previously missing budget details. [Read-family tests](../tests/conformance_engram_17_a4.rs) · [Review conformance](../tests/conformance_v16_aw7.rs)

Unix exact-spelling and alias tests cover entry identity ambiguity and count sibling stats. Snapshot loader tests compare the bulk output to the per-revision reader, count SELECT statements, and exercise a missing row and corrupt priority. These are implementation regressions. [Unix directory walk](../src/source/paths/unix_walk.rs) · [Ticket revision loader](../src/store/rev_store/ticket_rev.rs)

## 4. Proof sketches and premises

### Heat

Let `h` be the kind half-life in minutes, `r = 256·age/h` (integer division), `T[r]`
the shipped table. Implementation is `weight·T[r]/2^shift` integer floor. `T` is
non-increasing, `weight` is fixed, and `age` is clamped at zero, so heat is bounded by
`weight` and non-increasing in `as_of` for a fixed `last_touch`; at `r >= 16·256` it is
zero. The finite tests check every table bin and every minute to the cutoff. Remaining
premise: the source table itself is the specification; the inline test only checks the
table against a floating formula, not an exact independent integer recurrence.

### Ticket DAG

`done` is fixed per state. Define `S` as the least set containing a done story only when
all its prerequisites are in `S`. A topological order exists exactly for acyclic graphs;
induction over that order shows the implementation's `satisfied` set equals `S`, and
`blocked` equals the stories with at least one prerequisite outside `S`. The independent
oracle iterates to the same least fixpoint without using the implementation's
adjacency/topological code. The 1–4-node suite fixes topological label order and enumerates Todo/Done. The
5–6-node suite samples all three statuses. Edges are story→prerequisite, records are validated
before the graph; archive behavior is separate and remains a regression only.

### Lease state machine

The reference model stores only one `(story, epoch)` lease plus holder, beat sequence,
last heartbeat, expiry, and last beat model. Its transition table encodes the intended
precedence: identity/fence match, backward-clock freeze, expiry, then replay/advance. A
successful claim resets `beatSeq` to 0 and starts a new abstract token; a fresh/expired
claim is the only way to replace a holder; release and rollback are the only actions that
clear the row. The pure adapter calls the four public activity functions, and the SQLite
replay translates the same actions into real requests. The traces are bounded: depth 5
for the exhaustive state exploration and seven actions per representative SQLite trace.

## 5. Open assumptions and gaps

- No crash/reopen, `SIGKILL`, fsync, WAL-loss, disk-full, or multi-process schedule is
  modelled. The live replay observes responses and `claims`; a separate contention test
  compares competing claims on two SQLite connections with the two possible serial orders.
  It checks the live fence and one committed `claimed` event, not every SQL write.
- The depth-five model covers the pure precedence table and epoch clearing. It does not
  prove every dispatcher path uses those pure functions; the three SQLite traces only
  exercise `claim`, `heartbeat`, `release`, `rollback`, and `claims`.
- Prune/sweep, commit `releaseClaim`, operator revoke, and TTL overrides are exercised by
  historical regressions, not by the new generated model. Stale-claim liveness beyond
  the simple expiry table is open.
- OS freshness/racy-git behavior is platform evidence on this ext4 host, not a universal
  property. The web focus/print defects have no Rust oracle.
- Budget packing and pagination have no exhaustive generator yet; wire floors and byte
  bounds remain regression-tested.
- The heat table is trusted as the frozen 1.6.2 specification; a typo in the table would
  be accepted by both implementation and finite oracle.
- Historical bundled commits are split in §2b by observable failure, but not every split
  has a dedicated property or regression. The 54 behavioural candidates are **not** a
  complete all-bug proof.
- `cargo deny check` is red at this base on a pre-existing yanked `pin-project-lite
  0.2.18` advisory; this tests/docs change does not alter `Cargo.lock`.

## 6. Evidence commands

```sh
git rev-list --count 1227d16                              # 277
git rev-list --count --no-merges 1227d16                  # 261
git rev-list --count --merges 1227d16                     # 16
git log --no-merges --format='%h%x09%s' 1227d16 | rg -i '\b(fix|harden|regress)' | wc -l
                                                        # 66 candidates; 12 N
cargo nextest run --test conformance_v17_properties \
  --test conformance_v17_lease_model --test conformance_v17_lease_sqlite \
  --test conformance_v17_dag_sqlite                    # 9 checks
```

Red proof on this base used temporary local mutants, reverted before handoff:

- Pure boundary mutant: `evaluate_claim_acquisition` changed `now < expires_at` to
  `now <= expires_at`. `v17_lease_oracle_explores_every_action_trace_to_depth_five`
  failed at `[Claim(A), Tick, Tick, Tick] action Claim(A)` with `left: AlreadyClaimed,
  right: ExpireAndGrant`; after restore it passed. Logs:
  `target/v17_red_pure_claim_boundary.log`, `target/v17_green_pure_claim_boundary.log`.
- Store-only mutant: `apply_heartbeat_decision_tx` returned `expires_at + 1` for an
  exact beat replay. The pure model test stayed green, while
  `v17_lease_sqlite_replays_three_feature_traces` failed on the heartbeat replay
  `expiresAt` (`left: ...:51Z`, `right: ...:50Z`); after restore it passed. Logs:
  `target/v17_green_pure_store_mutant.log`,
  `target/v17_red_sqlite_replay_extend.log`,
  `target/v17_green_sqlite_replay_extend.log`.
- `git diff --exit-code -- src/core/activity.rs src/store/activity_store.rs` was clean
  after both restores. No product code is part of this change.

This red/green split is the evidence for the coverage boundary: the depth-five test
checks the pure reference/precedence table, while the three-trace test checks the real
SQLite transaction and response/state adapter. Neither test is a crash or multi-process
schedule proof.

## 7. Lease conformance CI

The `Lease conformance` workflow runs the bounded Rust model and SQLite checks. It is not a
TLA+/TLC model and does not sample staging or production. On pull requests, the drift check
flags changes to the mapped lease implementation unless the same PR updates the oracle,
replay, or this inventory with a coverage rationale. Reviewers still have to judge the
rationale and whether the model matches the code. A text change alone does not establish that.

```sh
bash tools/check-lease-model-drift.sh origin/main HEAD
cargo test --locked --test conformance_v17_lease_model --test conformance_v17_lease_sqlite
```

To make this a merge gate, require the `lease-conformance` check in the branch ruleset.
Deployment gating, if needed, is separate.

### Coverage review log

- **v1.8 (`feat/elr-v2-a8-wiring`):** `src/store/ledger.rs` changed only connection-open/close
  sidecar fencing (`engram.db.close.lock` + `SidecarConnection` for strict zero-write
  `impact --blast` opens). No lease state transition, transaction SQL, precedence rule, or
  heartbeat/claim behavior changed; existing finite-model and SQLite lease replay coverage
  is unchanged.
- **v1.9 (`feat/elr-v2-1-closed-loop`):** `src/store/ledger.rs` removed only the now-unused
  `SidecarKeeper` re-export after `src/store/telemetry.rs` migrated to `SidecarConnection`
  with `close.lock` fencing. No lease state transition, transaction SQL, precedence rule, or
  heartbeat/claim behavior changed; existing finite-model and SQLite lease replay coverage
  is unchanged.
