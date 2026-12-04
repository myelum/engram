# Where Engram can get faster and smaller

Measured on 3 December 2026 against `1227d16` and the installed Linux 1.6.2 binary. The public benchmark ran 1.6.0 on 1 December. The repo already contains the 1.6.1 and 1.6.2 changes. I would target **1.7.0** for the agent workflow and allow a **1.6.3** backport for independently verified fixes. [Implementation plan](../plans/2026-12-03-engram-17.md) · [Published results and method](https://engram.erzago.duckdns.org/#results)

## 1.7.0 release candidate measurements

The Linux candidate skips BPE when the serialized boot packet including LF fits both ceilings in bytes. Snapshot reads fetch up to 900 distinct ticket revisions per SQLite statement. Unix exact-spelling lookups avoid metadata reads for preceding siblings. The tests also exercise wire-legal retry budgets and identifier-boundary recall after a literal miss. [Budget fast path](../src/contract/budget.rs) · [Bulk loader](../src/store/rev_store/ticket_rev.rs) · [Unix name recovery](../src/source/paths/unix_walk.rs)

A fresh release CLI process performed each timed operation on ext4. Both binaries used the same prebuilt 1.6.2 fixtures. `boot/N` and `ready/N` use a fixed snapshot with N tickets. Index fixtures contain N tracked Rust files in one directory or groups of 16. Each timed index starts after a complete warm index. All fourteen workload output hashes matched. The p95 is the observed maximum with these small sample sizes. The small-ledger ready measurements include regressions of around 6%.

| Workload | Runs per version | Median ms, 1.6.2 → RC | p95 ms, 1.6.2 → RC | Median speedup |
| --- | ---: | ---: | ---: | ---: |
| `boot/0` | 11 | 27.95 → 1.88 | 28.68 → 17.33 | 14.83× |
| `ready/0` | 11 | 26.84 → 28.34 | 28.71 → 33.00 | 0.95× |
| `boot/100` | 11 | 26.88 → 2.11 | 27.24 → 7.16 | 12.74× |
| `ready/100` | 11 | 26.93 → 28.47 | 32.56 → 33.35 | 0.95× |
| `boot/2048` | 11 | 34.89 → 6.83 | 36.44 → 28.68 | 5.11× |
| `ready/2048` | 11 | 35.27 → 32.44 | 38.36 → 33.89 | 1.09× |
| `flat/64` | 7 | 29.18 → 28.18 | 29.80 → 29.35 | 1.04× |
| `sharded/64` | 7 | 28.44 → 29.64 | 40.68 → 32.51 | 0.96× |
| `flat/256` | 7 | 39.80 → 33.48 | 43.29 → 36.61 | 1.19× |
| `sharded/256` | 7 | 30.34 → 30.22 | 37.31 → 31.26 | 1.00× |
| `flat/1024` | 7 | 196.77 → 90.80 | 234.85 → 98.70 | 2.17× |
| `sharded/1024` | 7 | 49.74 → 42.42 | 54.78 → 43.60 | 1.17× |
| `flat/4096` | 3 | 2899.20 → 1054.57 | 3011.44 → 1068.66 | 2.75× |
| `sharded/4096` | 3 | 248.65 → 141.92 | 267.55 → 143.84 | 1.75× |

At 2,048 tickets, the ticket-revision loader went from 2,048 SELECTs to three. On the flat 64-file fixture, a separate debugger run counted 2,349 to 326 combined `newfstatat` and `statx` calls. These counts describe the work removed. The 100× result below concerns 256 reads over the existing persistent transport.

MiniMax M4 flagged the extra directory enumeration on the alias fallback. On a private case-insensitive NTFS image mounted with Linux lowntfs-3g, both public CLIs returned the same verified symbol and on-disk spelling for `file0001.rs` and `File0001.rs`. With 64 entries, the isolated lookup's median was 0.078 → 0.024 ms for exact spelling and 0.318 → 0.348 ms for the alias. At 1,024 entries it was 0.114 → 0.071 ms and 14.552 → 14.058 ms respectively. The harness called each version's actual name-recovery function 15 times in alternating order, with three lookups per sample. On this mount both versions also denied some files that the directory iterator failed to enumerate, including `file0063.rs` in the small fixture. These measurements apply to the verified entry. macOS/APFS normalization remains untested.

### Reader experiments and release decision

A 36-run pilot used deterministic predecessor state with three repetitions per cell. For the two 1.6.2 arms, the binary and fixture were identical. The stock instruction requested both a brief and a handoff. The candidate requested the brief first and allowed expansion. Each cell below shows median cumulative reader prompt tokens and correct runs out of three.

| Task | 1.6.0 with historical instruction | 1.6.2 double read | 1.6.2 brief first |
| --- | ---: | ---: | ---: |
| Hy4 resume T1 | 255,454 (2/3, one timeout) | 114,155 (3/3) | 102,804 (3/3) |
| Hy4 resume T3 | 69,875 (3/3) | 29,204 (3/3) | 15,966 (3/3) |
| DeepSeek relay C1 | — | 125,812 (3/3) | 160,373 (3/3) |
| DeepSeek relay C2 | — | 264,533 (3/3) | 310,158 (3/3) |
| DeepSeek relay C1 with a false note | — | 191,323 (3/3) | 243,642 (3/3) |

All six false-note readers rejected the trap. Mixing prompt and binary changes in the historical arm prevents isolating the version effect. Pairing by case and repetition gives different ratios from dividing arm medians. With two ordinary cases per model and no independent full-workflow confirmation, the pilot cannot establish the planned 20% win. Two host-parent directory presence checks were skipped by the copied benchmark harness because its testbed lives underneath those paths. The per-arm visibility probes were retained. These results guide experiments only.

A second pilot gave DeepSeek three previously unused synthetic cases, three times each, with either the JSON view or a compact rendering. The reader had no tools, thinking was off, and each pair saw JSON first. Median input-plus-output fell from 683 to 416 tokens. Exact answers fell from 8/9 to 5/9. In the case requiring a fact from a long note, JSON scored 3/3 and compact scored 0/3. This tests single-view retrieval. Retrieval after an additional tool call would require a separate experiment. The RC keeps the existing reader format and default instructions. Independent writers, more distinct cases, randomized order and the full four-model comparison remain open.

### Maintained code removed

A fresh Tokei 15 count of both trees assigns complete in-source Rust test modules to tests using Rust syntax. This refines the planning census below. The same file types and partition apply to both sides of this comparison.

| Category | 1.6.2 | 1.7 RC | Net |
| --- | ---: | ---: | ---: |
| Maintained implementation | 44,594 | 42,258 | -2,336 |
| Tests and SQL test fixtures | 41,458 | 43,104 | +1,646 |
| Generated benchmark table | 1,471 | 1,471 | +0 |

The implementation shrank by **2,336 lines (5.2%)**. Maintained TypeScript changed from 6,029 to 3,477 lines, while Rust changed from 33,327 to 33,543. The revised halfway target is 22,297 lines removed. Reaching it would require another 19,961 net lines.

### Compatibility and platform checks

A disposable 1.6.2 ledger supplied two frozen snapshots, historical reads, paginated results, error cases and a handoff. The compatibility harness compared exit codes and raw CLI output, including stderr, and compared the structured MCP responses in all four write/cache-refresh capability combinations. The 46 comparisons matched. The web build produced the same 15 files byte-for-byte. The archived results passed 15 dataset checks with 639 assertions. The integrated site passed 97 tests and a Chromium sweep at 390 and 1,280 pixels, in both themes, covering keyboard navigation, tables, theme changes and print.

A native Windows 11 run revealed a main-thread stack overflow and a read-only file handle used to flush the staged SQLite database. The MSVC CLI now reserves 8 MiB of stack. Engram opens its own staged files with write access for the genesis and backup flushes. Native tests exercise fresh CLI initialization, backup, restore, successful 1→2 and 5→6 migrations, and rollback on a failed migration. The Linux-hosted Windows Clippy check is separate. Windows GNU and native macOS remain untested.

On the final candidate, Linux ran 745 tests successfully with four ignored. Formatting, all-target Clippy and the dependency audit passed. The Windows MSVC selection ran 50 tests successfully, including the public Markdown entry point. The generated envelope equivalence test also passed on both platforms.

Terra’s 20-memory story reproduced a second budget failure on the original suggested pair. The final CLI rejected 128 tokens / 512 bytes and succeeded on the very next call at the advertised pair for each operation. Operator review required 473/1,096, resume required 456/2,173, JSON brief required 666/3,710, and Markdown brief required 671/3,732. Markdown rendered 2,709 bytes from the accepted page. A separate CLI regression checks that text excluded from the page cannot reappear in its Markdown. [Read-family tests](../tests/conformance_engram_17_a4.rs) · [Markdown CLI tests](../tests/conformance_v16_rt6.rs)

### Defect coverage

The defect inventory maps 66 candidate commits, including 54 behavioural candidates. It records which families have generated checks, named regression examples or open coverage. The heat checks cover the table and cutoff. The DAG checks enumerate topologically ordered labels through four nodes with Todo/Done assignments, then sample five and six nodes with three statuses. The lease oracle checks bounded action sequences through depth five, with three separate SQLite replay traces. Local changes to the expiry boundary and storing a retried heartbeat were both detected by their respective tests. The inventory states the open crash, concurrency, platform and unbounded-proof obligations. [Invariant inventory and test entry points](V17-INVARIANTS.md)

## What 100× looks like on this machine

| Experiment on Linux | Result | What to do with it |
| --- | ---: | --- |
| 256 reads of the same historical boot packet, same snapshot and time, two memory rows, 417 bytes per response | 7.1034 s spawning the CLI each time, 0.0569 s using one read-only stdio MCP session, **124.8×** across the batch | Reuse the connection in an integration that actually performs many reads. Count the number of reads per session before changing any default. |
| First MCP boot after the handshake, then subsequent calls in that same batch | 25.981 ms first, 0.089 ms median thereafter | A single short-lived session still pays startup. The batch clock includes spawn, handshake, reads and shutdown. It excludes model inference and schema context. |
| Warm full index of 1,024 tracked Rust files with one symbol each, unchanged, 1,024 checked and zero reindexed | 172.1 ms in one directory, 48.9 ms in directories of 16. First pass was 448.6 vs 103.8 ms. | Same amount of source, different directory shape. This identifies a workload for a path-lookup experiment. It does not measure a patch. |

The boot experiment used an isolated Git root and `ENGRAM_DATA_DIR` on tmpfs, one pinned invariant and one finding. It compared each CLI envelope byte-for-byte, including LF, with the text returned by `engram_boot` plus its framing LF. A Python parent timed the two batches back-to-back. The first is a fresh process per request with a warm filesystem. The second performs 256 real server calls. Larger packets, changing snapshots and sessions that perform only one read have different costs. [Transport parity test](../tests/conformance_transports.rs) · [Earlier indexing and transport benchmarks](BENCHMARK-REPORT.md)

I repeated the batch on ext4 with two memory rows, one snapshot and **a distinct UTC minute on every read**. Every returned envelope matched its CLI counterpart. Each batch starts and stops the server. At one read the CLI won narrowly. By 256 reads the total was over 100× faster in either execution order.

| Reads per session | Separate CLI processes | One MCP session | Batch speedup |
| ---: | ---: | ---: | ---: |
| 1 | 24.7 ms | 26.3 ms | 0.94× |
| 8 | 221.2 ms | 26.8 ms | 8.3× |
| 64 | 1.6222 s | 0.0321 s | 50.5× |
| 256, MCP measured first | 6.9374 s | 0.0532 s | 130.4× |
| 256, CLI measured first | 6.8924 s | 0.0537 s | 128.5× |

### Three changes I would profile first

1. **Avoid tokenizing a packet that already fits by construction.** The current serializer counts ordinary cl100k tokens even when the caller only needs a yes/no answer. Each token consumes at least one UTF-8 byte. If the serialized envelope including LF fits both ceilings *in bytes*, it must fit the token ceiling. Return it immediately on that branch. Keep exact BPE counts for measurements, negotiated retry hints, and ambiguous packets. Test compressible ASCII, punctuation, non-ASCII, pins and both truncated flags. Benchmark a fresh process as well as a warm one. This can remove cold tokenizer initialization on eligible commands. The gain still needs measuring. The earlier architecture review already proposed incremental packing. This smaller change has a direct equivalence argument. [Budget code](../src/contract/budget.rs) · [Earlier proposal](ARCHITECTURE-REVIEW.md)
2. **Stop asking the filesystem about preceding siblings on an exact-name hit.** On Unix, `recover_os_entry_name_fd` reads directory entries and calls `statat` on earlier names while looking for an exact match. A flat checkout makes that repeated work visible. Prototype an exact-spelling pass and do identity-based alias recovery on a miss. If enumeration still dominates, test reusing a request-local directory listing with identity revalidation. Count directory entries and metadata calls at 64, 256, 1,024 and 4,096 files. Retain the directory handle, exact spelling, nested-root policy, alias ambiguity and before/after identity checks. Test on a case-insensitive filesystem as well. Direct gix reads, the ignore cache, racy-safe stat skipping and batched publication already shipped in `d9b6d58`. [Unix lookup](../src/source/paths.rs)
3. **Load snapshot revisions in bulk.** Both `boot` and `ready` read a snapshot’s ticket map, then load one revision per ID. Story resume has a third copy. Prototype one set-root-scoped reader in the same deferred transaction. Compare SQLite statement count, elapsed time and allocated rows at 0, 100 and 2,048 tickets, with current and historical roots. A fall from thousands of statements to a handful would be a query-count win. End-to-end latency needs its own result. Require identical ranking, blocked state, cursor order and packet bytes at frozen time. [Boot and ready](../src/store/ledger_boot.rs) · [Resume](../src/store/ledger_resume.rs)

Track fresh CLI, first and repeated MCP calls, cold and unchanged indexing, and elapsed time per **completed agent task** separately. If Engram accounts for 5% of a task today, eliminating its runtime buys at most 1.053× for that task. Reducing the number of model turns is the larger opportunity there.

## What it would take to delete half

The tracked source census at `1227d16` uses Tokei code lines, excluding blank lines and comments. Counted extensions were Rust, SQL, TS/TSX, JS/JSX, shell, jq, HTML, CSS and Python. Documentation, assets, lockfiles and JSON configuration sit outside this denominator. Rust inline tests are assigned to tests. The generated benchmark table is assigned to fixtures.

| Counted category | Code lines | Half-target |
| --- | ---: | ---: |
| Maintained implementation across Rust, adapters, web and tools | 44,750 | **22,375** |
| Rust implementation alone, included above | 33,483 | **16,742** rounded up |
| Tests and SQL fixtures | 41,316 | Count separately |
| Generated benchmark fixture | 1,471 | Count separately |
| All counted source | 87,537 | 43,769 rounded up |

**The first deletion is real.** In an archive of the pinned commit, two Vite builds produced the same 15 output files with identical SHA-256 digests after 26 non-test TypeScript files were withdrawn. They represent 2,660 implementation lines, 5.9% of 44,750. Start with the 17 old files under `web/src/stage/` (1,341 lines). The larger cut includes modules used as independent oracles by current page tests. Preserve those fixtures and check Bun server entry points, direct consumers, browser interaction and package dependencies before counting a net deletion. The preceding React removal already landed in `8a7a118`. [Design inventory](../web/DESIGN.md) · [Current page tests](../web/src/page.test.ts)

The other nine files are `charts/plot-model.ts` and eight files under `web/src/lib/`: `benchmark-data.ts`, `coding-benchmark-data.ts`, `color.ts`, `guilloche.ts`, `heat-model.ts`, `progress.ts`, `release-benchmark-data.ts` and `release-columns.ts`. Static reachability starts at the browser entry, the Bun server and the results generator. I also compared the isolated build’s main JavaScript SHA-256 with the bundle served by the live site. They matched.

**Then remove duplicate responsibilities.** The 32 wire operation variants have hand-maintained mappings for names, decoding, validation, capabilities and MCP exposure. Try one declaration for the common metadata, retaining an explicit MCP allowlist. The audited functions occupy about 264 physical lines before replacements. Snapshot-read consolidation is the other promising cut because it can also reduce work. Two packet families repeat serialization and budget checking. Share that mechanism only where each family keeps its drop order, cursor and retry semantics. Compare net SLOC, diagnostics, public help, error codes, original hash preimages, old SQLite reads and all capability modes. [Wire requests](../src/contract/requests.rs) · [MCP schemas](../src/transport/mcp_schemas.rs) · [Task packets](../src/core/task_brief.rs)

**Treat test duplication as a separate saving.** An exact-function scan found 62 repeated groups in Rust integration tests, about 1,023 gross physical lines after retaining one copy per group. Common examples include `run_cli` and `now_utc_secs`. Extract fixture plumbing. Retain historical inputs, assertions and independently computed expected values.

Even the full 2,660-line web candidate leaves **19,715** implementation lines to find. Rust storage alone is about 11,764 implementation lines and source indexing about 6,691. Those modules implement distinct persistent and filesystem contracts. To pursue 50%, run a competing implementation of one large responsibility on the same golden corpus, measure its net size including its support code, and discard it if parity or savings fail. I would ship each proven reduction and retire the percentage target once the remaining candidates require sacrificing a contract. There is no measured route to the full 50% yet.

## Why some 1.6.0 runs consumed more tokens

I checked the live results and reproduced its generated dataset from the original audit. The raw round has 578 run records. The comparisons below match model, task case and repetition within that round, retain failed runs and exclude planted false-note cases. On relay, the plotted tokens belong to the **reader**. “Scratch” in that suite means the writer could leave `NOTES.md`. The process used Pi with extensions, MCP and context files disabled. Adapter injection cannot explain these rows. The runner sums prompt tokens across assistant turns, including cache reads and writes. Uncached input and monetary cost answer different questions. [Live results](https://engram.erzago.duckdns.org/#losses) · [Generated data](../web/src/results/bench.generated.ts) · [Dataset verification](../web/scripts/results-data.test.ts)

| Model and task | Baseline → 1.6.0 median prompt tokens | Change | Passes | Median tool calls | Site p vs baseline |
| --- | ---: | ---: | ---: | ---: | ---: |
| Hy4 resume | 84,190 → 134,735 | +60.0% | 8/9 → 7/9 | 15 → 21 | .2164 |
| DeepSeek relay reader | 185,359 → 278,588 | +50.3% | 6/6 → 6/6 | 20.5 → 22.5 | .8102 |
| GLM relay reader | 323,768 → 465,595 | +43.8% | 6/6 → 5/6 | 27 → 31 | .4712 |
| Muse relay reader | 220,696 → 233,397 | +5.8% | 6/6 → 5/6 | 16.5 → 18 | .6889 |

**Hy4 repeatedly explored the CLI.** All nine 1.6.0 resume runs issued `engram --read-only outline` with no path and received an error. The recorded argument digest matches those two literal arguments. I replayed the command on the same empty registered root: the archived 1.6.0 binary returned exit 2 and a 338-byte error, and installed 1.6.2 returned exit 0 and a 120-byte success. There were 24 failed Engram calls across nine runs. Both timeouts occurred on T1. Median uncached input actually **fell** from 33,940 to 22,646, despite the larger cumulative prompt. More turns let existing context be counted again. This explains a mechanism and identifies recoverable errors. These records do not isolate how much of the token delta each error caused.

Against **1.5.0 in the same round**, Hy4 resume rose from 69,841 to 134,735 (+92.9%). Eight of nine 1.5.0 runs also hit that bare-outline error. T3 moved from 53,231 to 134,735 while T1 and T2 medians both fell. The 1.6.0 versus 1.5.0 comparison therefore needs a T3-specific replay as well as the existing alias fix. GLM coding was the other increase across the 12 comparable cells, 308,924 → 347,371 (+12.4%, both 4/6 passes). GLM’s median was one Engram call and 2,951 output bytes in both arms. One of its two case medians went down. An enlarged Engram response is a poor explanation there. Relay has no 1.5.0 arm. [1.6.1 CLI fixes](../tests/conformance_v16_resume_cli.rs)

**Relay charges Engram for two overlapping reads.** The reader prompt explicitly required both `brief --story` and `handoff --story`. The file arms directed the reader to one file. On a disposable 1.6.2 story with one file and one next step, the brief was 598 bytes and the handoff 595. Both contained summary and next step. Only the handoff contained the longer notes. A single brief with expansion on demand is a concrete experiment. Keep a way to discover omitted notes. [Story packet assembly](../src/store/ledger_resume.rs) · [Brief contents](../src/core/brief.rs)

All 18 Engram readers in the three usable relay cells met the harness’s reuse criterion. DeepSeek and GLM had 8 and 27 CLI errors across their respective writer–reader pairs. Muse had zero. The logged Engram calls combine the two sessions, so those errors cannot all be charged to readers. On C2 alone, DeepSeek’s median reader tool calls rose from 21 to 35 and GLM’s from 28 to 34. GLM’s one failing reader timed out. Muse’s failing run missed Clippy. The median of each run’s **writer + reader** tokens also changes the picture. Against the notes baseline, GLM rose from 652k to 1,034k, DeepSeek from 572k to 692k, and Muse **fell** from 415k to 386k. Isolate packet shape, number of calls, writer quality and grading failures in separate trials.

The published within-round task summaries were −42.4% on resume (34/36), −44.4% on finding code (48/48), and −37.2% on bug fixes (20/24). Relay was +43.8% (16/18 versus notes 18/18). Hy4 relay had one matched run and is excluded from that aggregate. None of the four token increases in the table reached the site’s unadjusted .05 threshold. Four models shared a host, and production field telemetry lacks a comparable control. Treat these as prioritization evidence and preserve the wins in the next experiment. [Published method](https://engram.erzago.duckdns.org/#results)

To reproduce the raw counters locally, read the round’s `results/opencode/runs.jsonl`. Group by `suite,model,arm`, exclude cases ending in `-trap` and restrict to common `(case,rep)` within each task and model. Take medians of `prompt_tokens`, `uncached_input` and `tool_calls`. For relay add `writer_tokens + reader_tokens` per row *before* taking the median. Count failed wrapper calls from `engram_errors`. The harness and audit are archived under `~/.claude/handoffs/crew/2026-11-30/engram-bench-1.6/` and `2026-12-02/engram-bench-audit/`. Only aggregate results belong in the repository.

## Defects worth turning into properties immediately

| Evidence | Generalized property and independent oracle |
| --- | --- |
| **Current counterexample.** Empty registered root, `brief` with 470 lowercase x characters, JSON format and a 512-byte cap. It offers 79 tokens and 525 bytes. Retrying with those budgets exits 2. Retrying at 128 and 525 returns a 525-byte response. Earlier fixes `91b5950` and `be58f62` addressed this family elsewhere. | For each budgeted read on a frozen state, if a retry is representable, its suggested pair must be wire-legal and sufficient. Vary compressibility, Unicode, byte/token limits, row omissions and final LF. Preserve the smallest red case. |
| **Current counterexample to query-spelling equivalence.** Index only `pub fn read_cache() {}`. `recall loadCache` returns zero. `recall load_cache` and `recall 'load cache'` return the symbol as a relaxed hit. Query normalization lowercases before splitting. A current unit test even expects `HTTPServer` to remain unsplit. | Generate identifier components independently and render snake, camel, Pascal and acronym variants. On a fully examined literal miss, require a shared indexed component to be reachable in the relaxed result on a single-symbol fixture. Keep exact hits and resumable literal cursors higher priority. Approve this search semantic explicitly. [Query logic](../src/core/query.rs) · [Identifier splitter](../src/core/ident.rs) |
| `04034af` bundled auto-save replay, literal cursors and root encoding. `fa344d3` fixed chart redraw and focus. | Split each defect by observable outcome. Generate repeated request IDs and file edits against a reference receipt log, paginated queries against an ordered reference, and browser sequences of tab, focus, redraw and print against focus and entrance-count assertions. |

At this revision there are **261 non-merge commits**, 54 with fix-prefixed subjects, 15 of them web fixes. There are three Rust `proptest!` properties. Start the census with all commits, release bodies, benchmark failures and existing regression assertions. A fix can contain several defects, and one property can cover several fixes. Count a defect as covered when its property fails on the historical parent or a faithful local mutant and passes after the fix. Keep a reason and a platform-specific replay for boundaries that resist generation.

## What can be proved

For **unpinned base heat with a fixed kind and last-touch time**, the score is nonincreasing as `asOf` advances. The age bucket is nondecreasing. Inside each group of 256 buckets the shipped table is nonincreasing. At a group boundary the denominator doubles, and the next numerator uses 1,000,000 where the preceding entry was 501,356. Thus the rational value can only decrease there too. Integer flooring preserves order, the final cutoff is zero, and every initial weight is at most 1,000. Checking all six kinds gave 24,582 bucket outputs in range and 24,576 nonincreasing adjacent pairs. This argument covers the pure formula, fixed parameters and shipped table. Machine-checked refinement to the compiled implementation is open. [Heat implementation and table](../src/core/heat.rs)

For the remaining invariants, keep the assertion, assumptions, reference model, proof status and smallest failing trace together. Start with lease fencing across rollback/expiry, DAG satisfaction through transitive prerequisites, transaction/receipt atomicity, packet/cursor equivalence, and freshness of indexed evidence after an edit. Unbounded proofs belong on the pure transition rules. Bounded exploration plus replay through SQLite, the CLI and the relevant OS tests the implementation boundary. Track **proved under assumptions**, **checked within stated bounds**, **counterexample**, and **open** separately. [Ledger and lease contracts](ARCHITECTURE.md)
