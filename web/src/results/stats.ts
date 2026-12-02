/** What the results charts say, read from the generated module: tiles, rows, releases, losses. */

import { CELLS, RUNS, TOTALS } from "./bench.generated.ts";
import { ARMS, armName, MODELS, modelName, NEWEST, RELEASES, suiteLabel } from "./labels.ts";
import { median } from "./scale.ts";
import type { ArmId, Cell, ModelId, Run, SuiteId, Total } from "./types.ts";

/** A model, or every model at once. */
export type Pick = ModelId | "all";

/** A signed whole percent with a true minus sign: "+216%", "−44%", "0%". */
export function pct(change: number): string {
  const whole = Math.round(change);
  if (whole === 0) return "0%";
  return `${whole > 0 ? "+" : "−"}${Math.abs(whole)}%`;
}

/** Tokens in short form: 950, 8.4k, 347k, 1.1M. */
export function compact(tokens: number): string {
  if (tokens < 1000) return String(Math.round(tokens));
  if (tokens < 10_000) return `${(tokens / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  if (tokens < 999_500) return `${Math.round(tokens / 1000)}k`;
  return `${(tokens / 1e6).toFixed(1).replace(/\.0$/, "")}M`;
}

/** One setup's total on a task; throws when the data lacks it. */
export function totalOf(suite: SuiteId, arm: ArmId): Total {
  const total = TOTALS.find((t) => t.suite === suite && t.arm === arm);
  if (!total) throw new Error(`no ${arm} total for ${suite}`);
  return total;
}

/** A headline tile: the newest release's median change and passes, and the baseline to beat. */
export type Tile = {
  readonly suite: SuiteId;
  readonly change: number;
  readonly passed: number;
  readonly runs: number;
  readonly models: number;
  /** A setup that passed fewer runs, named beside the passes; absent when none did. */
  readonly versus?: { readonly name: string; readonly passed: number };
};

/** The headline tile of a task. The setup it names is the one with the fewest passes. */
export function tileOf(suite: SuiteId): Tile {
  const total = totalOf(suite, NEWEST);
  const worst = TOTALS.filter((t) => t.suite === suite && !t.arm.startsWith("engram")).sort(
    (a, b) => a.passed - b.passed,
  )[0];
  const tile = {
    suite,
    change: total.change,
    passed: total.passed,
    runs: total.runs,
    models: total.models,
  };
  if (!worst || worst.passed >= total.passed) return tile;
  const name = worst.arm === "handoff" ? "written handoff" : "from scratch";
  return { ...tile, versus: { name, passed: worst.passed } };
}

/** One row of the strip plot: a setup's runs on a task, and the picked model's median. */
export type Row = {
  readonly arm: ArmId;
  readonly name: string;
  readonly runs: readonly Run[];
  readonly picked: readonly Run[];
  readonly median: number;
  readonly passed: number;
};

/** The strip plot's rows for a task, with `pick` deciding which runs set the median and passes. */
export function rowsOf(suite: SuiteId, pick: Pick): Row[] {
  return ARMS.flatMap((arm) => {
    const runs = RUNS.filter(([, s, a]) => s === suite && a === arm);
    if (!runs.length) return [];
    const picked = pick === "all" ? runs : runs.filter(([model]) => model === pick);
    const median_ = median(picked.map(([, , , tokens]) => tokens));
    const passed = picked.filter((run) => run[5] === 1).length;
    return [{ arm, name: armName(arm, suite), runs, picked, median: median_, passed }];
  });
}

/** The smallest and largest run of a task, so every model's view shares one axis. */
export function domainOf(suite: SuiteId): [number, number] {
  const tokens = RUNS.filter(([, s]) => s === suite).map(([, , , t]) => t);
  return [Math.min(...tokens), Math.max(...tokens)];
}

/** A task's releases and their median change against the baseline, oldest first. */
export type Progress = {
  readonly suite: SuiteId;
  readonly steps: readonly { readonly arm: ArmId; readonly change: number }[];
};

/** Release progression per task, within this one round; a task lists only releases it ran. */
export function progression(order: readonly SuiteId[]): Progress[] {
  return order.map((suite) => ({
    suite,
    steps: RELEASES.flatMap((arm) => {
      const total = TOTALS.find((t) => t.suite === suite && t.arm === arm);
      return total ? [{ arm, change: total.change }] : [];
    }),
  }));
}

/** The newest release's cell for a model and task, beside the baseline's passes. */
export type HeatCell = Cell & { readonly basePassed: number; readonly baseTokens: number };

/** The newest release's cell, or undefined when the model has no runs of the task. */
export function heatOf(model: ModelId, suite: SuiteId): HeatCell | undefined {
  const find = (arm: ArmId) =>
    CELLS.find((c) => c.model === model && c.suite === suite && c.arm === arm);
  const cell = find(NEWEST);
  const base = find("scratch");
  return cell && base ? { ...cell, basePassed: base.passed, baseTokens: base.tokens } : undefined;
}

/** The newest release's worst token changes, charted cells only, worst first. */
export function losses(count: number): Cell[] {
  return CELLS.filter((c) => c.arm === NEWEST && !c.lowN && c.vsScratch >= 10)
    .sort((a, b) => b.vsScratch - a.vsScratch)
    .slice(0, count);
}

/** One line naming the biggest losses, each with its model, task and change. */
export function lossLine(count: number): string {
  const parts = losses(count).map(
    (c) => `${modelName(c.model)} on ${suiteLabel(c.suite)} (${pct(c.vsScratch)})`,
  );
  const list =
    parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : (parts[0] ?? "");
  return `Biggest losses: ${list}, each against its own baseline.`;
}

/** Cells too small to chart, which the table names instead. */
export const smallCells = (): Cell[] => CELLS.filter((c) => c.lowN);

/** "A", "A and B", "A, B and C". */
const andList = (items: readonly string[]): string =>
  items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}` : (items[0] ?? "");

/** The method note on sample size and significance, counted from the cells it describes. */
export function gapsLine(): string {
  const charted = CELLS.filter((c) => c.arm === NEWEST && !c.lowN);
  const clear = charted.filter((c) => c.p !== null && c.p < 0.05);
  const fixers = clear
    .filter((c) => c.suite === "coding")
    .map((c) => MODELS.find((m) => m.id === c.model)?.short ?? c.model);
  const fixes =
    fixers.length === 0
      ? "and none on bug fixes does"
      : fixers.length === 1
        ? `and on bug fixes only ${fixers[0]}'s does`
        : `and on bug fixes ${andList(fixers.map((n) => `${n}'s`))} do`;
  const most = Math.max(...CELLS.map((c) => c.runs));
  return `At most ${most} runs per model, task and setup: ${clear.length} of ${charted.length} ${NEWEST.replace("engram-", "engram ")} gaps reach p<.05, ${fixes}.`;
}
