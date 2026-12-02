/** Paper always gets every chart drawn in full: the print rule must outrank every wait rule. */

import { describe, expect, it } from "bun:test";
import { readdirSync } from "node:fs";

type Spec = readonly [number, number, number];

const dir = new URL("./styles/", import.meta.url);
const sheets = readdirSync(dir)
  .filter((name) => name.endsWith(".css"))
  .map((name) => ({ name, text: "" }));
for (const sheet of sheets) {
  sheet.text = (await Bun.file(new URL(sheet.name, dir)).text()).replace(/\/\*[\s\S]*?\*\//g, "");
}

/** The specificity of one complex selector (ids, classes/attributes/pseudo-classes, types). */
function specificity(selector: string): Spec {
  let s = selector.replace(/"[^"]*"|'[^']*'/g, '""').replace(/:(?:not|is|has)\(/g, "(");
  const count = (re: RegExp): number => {
    const found = s.match(re)?.length ?? 0;
    s = s.replace(re, " ");
    return found;
  };
  const pseudoElements = count(/::[\w-]+/g);
  const attrs = count(/\[[^\]]*\]/g);
  const ids = count(/#[\w-]+/g);
  const classes = count(/\.[\w-]+/g) + attrs + count(/:[\w-]+(?:\([^)]*\))?/g);
  const types = count(/(?:^|[\s>+~(,])[a-zA-Z][\w-]*/g) + pseudoElements;
  return [ids, classes, types];
}

const above = (a: Spec, b: Spec): boolean => {
  for (const i of [0, 1, 2] as const) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
};

/** Every selector that is a "wait" state: the rules that empty a block until it is seen. */
const waitRules = sheets.flatMap(({ name, text }) =>
  [...text.matchAll(/([^{}@]+)\{/g)]
    .flatMap((m) => (m[1] ?? "").split(","))
    .map((sel) => sel.trim())
    .filter((sel) => sel.includes('[data-motion="wait"]'))
    .map((sel) => ({ name, sel, spec: specificity(sel) })),
);

/** The selectors the print block uses to reset every block in full. */
const printText = sheets.find((s) => s.name === "motion.css")?.text ?? "";
const printBlock = printText.slice(printText.indexOf("@media print"));
const printRules = [...printBlock.matchAll(/([^{}@]+)\{/g)]
  .flatMap((m) => (m[1] ?? "").split(","))
  .map((sel) => sel.trim())
  .filter((sel) => sel.includes("[data-motion]"));

describe("print stylesheet", () => {
  it("finds the wait rules and the print rules it compares", () => {
    expect(waitRules.length).toBeGreaterThan(10);
    expect(printRules.length).toBeGreaterThan(3);
  });

  it("reads specificity like the browser", () => {
    expect(specificity('.fd-grid[data-motion="wait"] .fd-track i')).toEqual([0, 3, 1]);
    expect(specificity('.shelf[data-motion="wait"] ol i::before')).toEqual([0, 2, 3]);
    expect(specificity("[data-motion][data-motion] *")).toEqual([0, 2, 0]);
  });

  it("outranks every wait rule, so the field grid prints in full", () => {
    const weakest = printRules.map(specificity).reduce((a, b) => (above(a, b) ? b : a));
    const losers = waitRules.filter(({ spec }) => !above(weakest, spec));
    expect(losers.map(({ name, sel }) => `${name}: ${sel}`)).toEqual([]);
  });
});
