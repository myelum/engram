/** The table view of each results chart: every value as text, built from the same data. */

import { CELLS } from "./bench.generated.ts";
import { el } from "./draw.ts";
import { ARMS, armName, MODELS, modelName, SUITES, suiteLabel } from "./labels.ts";
import { RELEASE_ORDER } from "./release.ts";
import { pct, progression, smallCells, totalOf } from "./stats.ts";
import type { SuiteId } from "./types.ts";

const num = (n: number): string => n.toLocaleString("en-US");

/** A table from a header row and body rows; every cell goes in as text. */
function table(
  caption: string,
  head: readonly string[],
  rows: readonly (readonly string[])[],
): HTMLElement {
  const box = el("div", "scroll");
  const t = el("table", "rs-table");
  t.append(el("caption", "", caption));
  const thead = el("thead", "");
  const tr = el("tr", "");
  for (const words of head) {
    const th = el("th", "", words);
    th.scope = "col";
    tr.append(th);
  }
  thead.append(tr);
  const body = el("tbody", "");
  for (const row of rows) {
    const line = el("tr", "");
    row.forEach((words, i) => {
      const cell = el(i ? "td" : "th", "", words);
      if (!i) (cell as HTMLTableCellElement).scope = "row";
      line.append(cell);
    });
    body.append(line);
  }
  t.append(thead, body);
  box.append(t);
  return box;
}

/** Every model's medians for one task: setups down, models across; one-run cells marked. */
export function stripTable(suite: SuiteId): HTMLElement {
  const rows = ARMS.flatMap((arm) => {
    const cells = MODELS.map((m) =>
      CELLS.find((c) => c.model === m.id && c.suite === suite && c.arm === arm),
    );
    if (cells.every((c) => !c)) return [];
    const text = cells.map((c) =>
      c ? `${num(c.tokens)} · ${c.passed}/${c.runs}${c.lowN ? " (n=1, not charted)" : ""}` : "–",
    );
    return [[armName(arm, suite), ...text]];
  });
  const small = smallCells().filter((c) => c.suite === suite);
  const note = small.length
    ? ` ${[...new Set(small.map((c) => modelName(c.model)))].join(", ")} ran one matched run per setup here, too few to chart.`
    : "";
  return table(
    `${suiteLabel(suite)}: median prompt tokens and runs passed, per model.${note}`,
    ["Setup", ...MODELS.map((m) => m.name)],
    rows,
  );
}

/** Each release's median change and passes, per task. */
export function releaseTable(): HTMLElement {
  const rows = progression(RELEASE_ORDER).flatMap(({ suite, steps }) =>
    steps.map((step) => {
      const total = totalOf(suite, step.arm);
      return [
        `${suiteLabel(suite)}, ${step.arm.replace("-", " ")}`,
        pct(step.change),
        `${total.passed}/${total.runs}`,
      ];
    }),
  );
  return table(
    "Median over models of each model's change in prompt tokens against the task's baseline.",
    ["Task and release", "Tokens", "Passed"],
    rows,
  );
}

/** engram 1.6.0 against each model's baseline, every model and task. */
export function heatTable(): HTMLElement {
  const rows = MODELS.flatMap((model) =>
    SUITES.flatMap(({ id }) => {
      const find = (arm: string) =>
        CELLS.find((c) => c.model === model.id && c.suite === id && c.arm === arm);
      const [cell, base] = [find("engram-1.6.0"), find("scratch")];
      if (!cell || !base) return [];
      return [
        [
          `${model.name}, ${suiteLabel(id)}`,
          num(cell.tokens),
          num(base.tokens),
          `${pct(cell.vsScratch)}${cell.lowN ? " (n=1)" : ""}`,
          `${cell.passed}/${cell.runs} vs ${base.passed}/${base.runs}`,
          cell.p === null ? "–" : cell.p < 0.001 ? "<0.001" : cell.p.toFixed(3),
        ],
      ];
    }),
  );
  return table(
    "engram 1.6.0 against the baseline (from scratch; on Hand over, the notes file). p: Mann-Whitney on run tokens.",
    ["Model and task", "engram 1.6.0", "Baseline", "Change", "Passed", "p"],
    rows,
  );
}
