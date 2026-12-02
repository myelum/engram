/**
 * Reduces the benchmark audit's `dataset.json` to the numbers the results section ships:
 * `bun scripts/results-data.ts <dataset.json>` writes `src/results/bench.generated.ts`.
 * Only numbers and model, task, setup and release labels pass; no source paths or names.
 */

import type {
  ArmId,
  Cell,
  Coverage,
  Field,
  ModelId,
  Outcome,
  Run,
  SuiteId,
  Total,
} from "../src/results/types.ts";

/** The parts of the audit dataset this script reads. */
export type Dataset = {
  readonly generated: string;
  readonly round16: {
    readonly runs: readonly RawRun[];
    readonly cells: readonly RawCell[];
    readonly suiteTotals: readonly RawTotal[];
  };
  readonly field: RawField;
};
type RawRun = {
  model: ModelId;
  suite: SuiteId;
  arm: ArmId;
  case: string;
  rep: number;
  tokens: number;
  wall: number;
  pass: boolean;
  timedOut: boolean;
  trap: boolean;
};
type Versus = { tokensPct: number; tokensMWp: number | null } | null;
type RawCell = {
  model: ModelId;
  suite: SuiteId;
  arm: ArmId;
  n: number;
  medTokens: number;
  medWall: number;
  pass: number;
  lowN: boolean;
  vsScratch: Versus;
  vsHandoff: Versus;
};
type RawTotal = {
  suite: SuiteId;
  arm: ArmId;
  models: readonly string[];
  pass: number;
  passN: number;
  medTokensVsScratchPct: number;
};
type Since = { runs: number; briefed: number };
type RawField = {
  snapshotAt: string;
  runs: {
    byHarness: {
      antigravity: { firstPacketAt: string; sinceFirstPacket: Since };
      claude: { firstPacketAt: string; sinceFirstPacketByKind: { main: Since; subagent: Since } };
    };
  };
  claims: {
    events: Readonly<Record<string, number>>;
    byClaim: Readonly<Record<string, number>>;
    range: readonly [string, string];
  };
};

/** Everything the generated module exports. */
export type Bench = {
  readonly generated: string;
  readonly runs: readonly Run[];
  readonly cells: readonly Cell[];
  readonly totals: readonly Total[];
  readonly field: Field;
};

const SUITE_ORDER: readonly SuiteId[] = ["resume", "discovery", "coding", "relay"];
const ARM_ORDER: readonly ArmId[] = [
  "scratch",
  "handoff",
  "engram-1.4.0",
  "engram-1.5.0",
  "engram-1.6.0",
];

const outcome = (run: RawRun): Outcome => (run.pass ? 1 : run.timedOut ? -1 : 0);
const order = (run: RawRun) => [SUITE_ORDER.indexOf(run.suite), ARM_ORDER.indexOf(run.arm)];

/** Trap runs and the runs of too-small cells stay out; the rest sort by task, setup and size. */
function reduceRuns(runs: readonly RawRun[], cells: readonly RawCell[]): Run[] {
  const small = new Set(cells.filter((c) => c.lowN).map((c) => `${c.model}/${c.suite}`));
  return runs
    .filter((run) => !run.trap && !small.has(`${run.model}/${run.suite}`))
    .sort((a, b) => {
      const [sa = 0, aa = 0] = order(a);
      const [sb = 0, ab = 0] = order(b);
      return sa - sb || aa - ab || a.model.localeCompare(b.model) || a.tokens - b.tokens;
    })
    .map((run) => [run.model, run.suite, run.arm, run.tokens, run.wall, outcome(run)] as const);
}

function reduceCell(cell: RawCell): Cell {
  return {
    model: cell.model,
    suite: cell.suite,
    arm: cell.arm,
    runs: cell.n,
    tokens: cell.medTokens,
    wall: cell.medWall,
    passed: cell.pass,
    lowN: cell.lowN,
    vsScratch: cell.vsScratch?.tokensPct ?? 0,
    p: cell.arm === "scratch" ? null : (cell.vsScratch?.tokensMWp ?? null),
    vsHandoff: cell.vsHandoff ? cell.vsHandoff.tokensPct : null,
  };
}

function reduceField(field: RawField): Field {
  const { antigravity, claude } = field.runs.byHarness;
  const coverage = (key: Coverage["key"], since: string, part: Since): Coverage => ({
    key,
    briefed: part.briefed,
    sessions: part.runs,
    since,
  });
  const count = (suffix: string) =>
    Object.entries(field.claims.events)
      .filter(([name]) => name.endsWith(`:${suffix}`))
      .reduce((sum, [, n]) => sum + n, 0);
  return {
    snapshotAt: field.snapshotAt,
    coverage: [
      coverage("antigravity", antigravity.firstPacketAt, antigravity.sinceFirstPacket),
      coverage("claude-main", claude.firstPacketAt, claude.sinceFirstPacketByKind.main),
      coverage("claude-subagent", claude.firstPacketAt, claude.sinceFirstPacketByKind.subagent),
    ],
    leases: {
      claimed: count("claimed"),
      revoked: field.claims.byClaim.revoked ?? 0,
      expired: field.claims.byClaim.expired ?? 0,
      released: count("released"),
      from: field.claims.range[0],
      to: field.claims.range[1],
    },
  };
}

/** The shipped numbers for a dataset. */
export function reduce(data: Dataset): Bench {
  const { runs, cells, suiteTotals } = data.round16;
  return {
    generated: data.generated,
    runs: reduceRuns(runs, cells),
    cells: cells.map(reduceCell),
    totals: suiteTotals.map((t) => ({
      suite: t.suite,
      arm: t.arm,
      models: t.models.length,
      passed: t.pass,
      runs: t.passN,
      change: t.medTokensVsScratchPct,
    })),
    field: reduceField(data.field),
  };
}

/** The module source for `bench`, before formatting. */
export function render(bench: Bench): string {
  const json = (value: unknown) => JSON.stringify(value);
  return `/** Generated by scripts/results-data.ts from the benchmark audit's dataset.json. Do not edit. */

import type { Cell, Field, Run, Total } from "./types.ts";

/** When the audit counted these numbers, ISO UTC. */
export const GENERATED = ${json(bench.generated)};

/** Every 1.6-round run that the strip plot draws: traps and too-small cells left out. */
export const RUNS: readonly Run[] = [
${bench.runs.map((run) => `  ${json(run)},`).join("\n")}
];

/** Medians per model, task and setup, on the matched cut. */
export const CELLS: readonly Cell[] = ${json(bench.cells)};

/** Passes and the median change per task and setup, over every model. */
export const TOTALS: readonly Total[] = ${json(bench.totals)};

/** The field snapshot: briefing coverage and claim outcomes. */
export const FIELD: Field = ${json(bench.field)};
`;
}

if (import.meta.main) {
  const path = process.argv[2];
  if (!path) throw new Error("usage: bun scripts/results-data.ts <dataset.json>");
  const bench = reduce((await Bun.file(path).json()) as Dataset);
  const out = new URL("../src/results/bench.generated.ts", import.meta.url).pathname;
  await Bun.write(out, render(bench));
  const biome = new URL("../node_modules/.bin/biome", import.meta.url).pathname;
  const formatted = Bun.spawnSync([biome, "format", "--write", out]);
  if (formatted.exitCode !== 0) throw new Error(formatted.stderr.toString());
  console.log(`wrote ${bench.runs.length} runs and ${bench.cells.length} cells`);
}
