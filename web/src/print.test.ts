/** Paper always gets every chart drawn in full: the print rule must outrank and reset every wait rule. */

import { describe, expect, it } from "bun:test";
import { readdirSync } from "node:fs";

type Spec = readonly [number, number, number];
type Rule = {
  readonly file: string;
  readonly sel: string;
  readonly body: string;
  readonly at: string;
};

const dir = new URL("./styles/", import.meta.url);
const files = readdirSync(dir).filter((name) => name.endsWith(".css"));

/** Splits at commas outside parentheses and brackets: `a:is(b, c), d` is two selectors. */
function splitList(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (const [i, ch] of [...text].entries()) {
    if (ch === "(" || ch === "[") depth += 1;
    else if (ch === ")" || ch === "]") depth -= 1;
    else if (ch === "," && depth === 0) {
      parts.push(text.slice(from, i));
      from = i + 1;
    }
  }
  parts.push(text.slice(from));
  return parts.map((part) => part.trim()).filter(Boolean);
}

/** Every rule that holds declarations, with the at-rules it sits inside (outermost first). */
function rulesOf(file: string, css: string): Rule[] {
  const rules: Rule[] = [];
  const stack: { prelude: string; nested: boolean }[] = [];
  let buffer = "";
  for (const ch of css.replace(/\/\*[\s\S]*?\*\//g, "")) {
    if (ch === "{") {
      const top = stack.at(-1);
      if (top) top.nested = true;
      stack.push({ prelude: buffer.trim(), nested: false });
      buffer = "";
    } else if (ch === "}") {
      const closed = stack.pop();
      if (closed && !closed.nested) {
        const at = stack.map((s) => s.prelude).join(" ");
        for (const sel of splitList(closed.prelude)) rules.push({ file, sel, body: buffer, at });
      }
      buffer = "";
    } else if (ch === ";" && stack.length === 0) buffer = "";
    else buffer += ch;
  }
  return rules;
}

const rules = (
  await Promise.all(files.map(async (f) => rulesOf(f, await Bun.file(new URL(f, dir)).text())))
).flat();

const isWait = (sel: string): boolean => /\[data-motion\s*=\s*["']?wait["']?\s*\]/.test(sel);
const waitRules = rules.filter((r) => isWait(r.sel) && !r.at.startsWith("@keyframes"));
const printRules = rules.filter(
  (r) => r.at.includes("@media print") && r.sel.includes("[data-motion]"),
);

const above = (a: Spec, b: Spec): boolean => {
  for (const i of [0, 1, 2] as const) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
};
const widest = (specs: readonly Spec[]): Spec =>
  specs.reduce((a, b) => (above(b, a) ? b : a), [0, 0, 0]);

/** The specificity of one complex selector: :is, :not and :has count as their widest argument. */
function specificity(selector: string): Spec {
  let s = selector.replace(/"[^"]*"|'[^']*'/g, '""');
  let [ids, classes, types] = [0, 0, 0];
  for (;;) {
    const open = s.match(/:(is|not|has|where)\(/);
    if (!open || open.index === undefined) break;
    const start = open.index + open[0].length;
    let depth = 1;
    let end = start;
    while (depth > 0 && end < s.length) depth += s[end++] === "(" ? 1 : s[end - 1] === ")" ? -1 : 0;
    const inner = s.slice(start, end - 1);
    if (open[1] !== "where") {
      const [i, c, t] = widest(splitList(inner).map(specificity));
      ids += i;
      classes += c;
      types += t;
    }
    s = s.slice(0, open.index) + s.slice(end);
  }
  const count = (re: RegExp): number => {
    const found = s.match(re)?.length ?? 0;
    s = s.replace(re, " ");
    return found;
  };
  const pseudoElements = count(/::[\w-]+/g);
  const attrs = count(/\[[^\]]*\]/g);
  ids += count(/#[\w-]+/g);
  classes += count(/\.[\w-]+/g) + attrs + count(/:[\w-]+(?:\([^)]*\))?/g);
  types += count(/(?:^|[\s>+~(,])[a-zA-Z][\w-]*/g) + pseudoElements;
  return [ids, classes, types];
}

const properties = (body: string): string[] =>
  [...body.matchAll(/(?:^|;)\s*([a-z-]+)\s*:/g)].map((m) => m[1] ?? "");

describe("print stylesheet", () => {
  it("finds the wait rules and the print rules it compares", () => {
    expect(waitRules.length).toBeGreaterThan(10);
    expect(printRules.length).toBeGreaterThan(3);
  });

  it("reads specificity like the browser", () => {
    expect(specificity('.fd-grid[data-motion="wait"] .fd-track i')).toEqual([0, 3, 1]);
    expect(specificity(".fd-grid[data-motion='wait'] .fd-track i")).toEqual([0, 3, 1]);
    expect(specificity('.shelf[data-motion="wait"] ol i::before')).toEqual([0, 2, 3]);
    expect(specificity("[data-motion][data-motion] *")).toEqual([0, 2, 0]);
    expect(specificity(".a:is(.b, #c .d) i")).toEqual([1, 2, 1]);
    expect(specificity(".a:where(.b, #c)")).toEqual([0, 1, 0]);
  });

  it("splits selector lists only outside parentheses", () => {
    expect(splitList(".a:is(.b, .c), .d")).toEqual([".a:is(.b, .c)", ".d"]);
    expect(isWait("[data-motion='wait'] i")).toBe(true);
    expect(isWait("[data-motion=wait] i")).toBe(true);
    expect(isWait('[data-motion="go"] i')).toBe(false);
  });

  it("outranks every wait rule, so the field grid prints in full", () => {
    const weakest = printRules
      .map((r) => specificity(r.sel))
      .reduce((a, b) => (above(a, b) ? b : a));
    const losers = waitRules.filter((r) => !above(weakest, specificity(r.sel)));
    expect(losers.map((r) => `${r.file}: ${r.sel}`)).toEqual([]);
  });

  it("resets every property a wait rule sets", () => {
    const reset = new Set(printRules.flatMap((r) => properties(r.body)));
    const waitSets = new Set(waitRules.flatMap((r) => properties(r.body)));
    expect([...waitSets].filter((p) => !reset.has(p))).toEqual([]);
  });
});
