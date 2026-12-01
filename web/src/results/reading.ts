/** The words the results section derives from the data: takeaways, verdicts and losses. */

import type { Arms, Cell, ModelRun, SuiteId } from "../lib/rounds.ts";
import { baseline, SUITES } from "./data.ts";

/** Ratios within this of 1 read as the same. */
const SAME = 0.05;

const share = (ratio: number) => `${Math.round(Math.abs(1 - ratio) * 100)}%`;

/** "no model out of n" and "all n models", as English says them for one and two. */
const none = (n: number) =>
  n === 1 ? "the one model that ran it" : n === 2 ? "either of the 2 models" : `any of ${n} models`;
const every = (n: number) =>
  n === 1 ? "the one model that ran it" : n === 2 ? "both models" : `all ${n} models`;

const list = (names: readonly string[]) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

const rate = (cell: Cell) => cell.passed / cell.runs;

/** One model's newest engram against its own fresh start. */
type Pair = { readonly model: ModelRun; readonly engram: Cell; readonly scratch: Cell };

function pairs(suite: SuiteId, runs: readonly ModelRun[]): readonly Pair[] {
  return runs.flatMap((model) => {
    const { engram, scratch } = model.suites[suite] ?? {};
    return engram && scratch ? [{ model, engram, scratch }] : [];
  });
}

/** How one model's engram compares in prompt tokens, in words and as a tone. */
export function verdict(
  engram: Cell,
  scratch: Cell,
  suite: SuiteId,
): { readonly words: string; readonly tone: "better" | "worse" | "same" } {
  const ratio = engram.tokens / scratch.tokens;
  const { than } = baseline(suite);
  if (ratio < 1 - SAME)
    return { words: `${share(ratio)} fewer prompt tokens than ${than}`, tone: "better" };
  if (ratio > 1 + SAME)
    return { words: `${share(ratio)} more prompt tokens than ${than}`, tone: "worse" };
  return { words: `About the same prompt tokens as ${than}`, tone: "same" };
}

function tokenLead(suite: SuiteId, all: readonly Pair[]): string {
  const of = (p: Pair) => p.engram.tokens / p.scratch.tokens;
  const less = all.filter((p) => of(p) < 1 - SAME).length;
  const more = all.filter((p) => of(p) > 1 + SAME);
  const relay = suite === "relay";
  const who = relay ? "With engram 1.6.0, the second agent" : "engram 1.6.0";
  const against = relay ? baseline(suite).than : "a fresh start";
  const n = all.length;
  const first =
    less === 0
      ? `${who} did not read less than ${against} on ${none(n)}.`
      : `${who} read less than ${against} on ${less === n ? every(n) : `${less} of ${n} models`}.`;
  if (more.length === n) {
    const each = more.map((p) => `${share(of(p))} on ${p.model.short}`);
    return `${who} read more than ${against} on ${every(n)}, by ${list(each)}.`;
  }
  const [worst] = more;
  if (!worst) return first;
  const names = more.map((p) => p.model.short);
  const how = more.length === 1 ? `${share(of(worst))} more` : "more";
  return `${first} On ${list(names)} it read ${how}.`;
}

function outcomes(suite: SuiteId, all: readonly Pair[]): string {
  const faster = all.filter((p) => p.engram.wallSeconds < p.scratch.wallSeconds * (1 - SAME));
  const score = (p: Pair) =>
    `${p.model.short} (${p.engram.passed}/${p.engram.runs} against ${p.scratch.passed}/${p.scratch.runs})`;
  const words = [
    faster.length
      ? `It finished sooner on ${faster.length} of ${all.length}.`
      : `It did not finish sooner on ${none(all.length)}.`,
  ];
  const more = all.filter((p) => rate(p.engram) > rate(p.scratch));
  const fewer = all.filter((p) => rate(p.engram) < rate(p.scratch));
  if (more.length) words.push(`It passed more runs on ${list(more.map(score))}.`);
  if (fewer.length) words.push(`It passed fewer on ${list(fewer.map(score))}.`);
  if (!more.length && !fewer.length)
    words.push(`It passed as many runs as ${baseline(suite).than}.`);
  return [...words, ...cappedNote(suite, all)].join(" ");
}

/** A median at the time limit means half the runs or more were stopped there. */
function cappedNote(suite: SuiteId, all: readonly Pair[]): readonly string[] {
  const limit = SUITES.find((s) => s.id === suite)?.limit ?? Number.POSITIVE_INFINITY;
  const names = all.filter((p) => p.scratch.wallSeconds >= limit).map((p) => p.model.short);
  if (!names.length) return [];
  const { than } = baseline(suite);
  return [`On ${list(names)}, half or more of the runs ${than} hit the ${limit} s limit.`];
}

/** The takeaway of one task for the current round: tokens first, then time and passes. */
export function reading(
  suite: SuiteId,
  runs: readonly ModelRun[],
): { readonly lead: string; readonly detail: string } {
  const all = pairs(suite, runs);
  if (!all.length) return { lead: "engram 1.6.0 has no runs of this task yet.", detail: "" };
  return { lead: tokenLead(suite, all), detail: outcomes(suite, all) };
}

/** Every way the newest engram did worse than another setup on one task. */
function shortfalls(suite: SuiteId, arms: Arms): readonly string[] {
  const { engram, scratch, previous, older, handoff } = arms;
  if (!engram || !scratch) return [];
  const { than } = baseline(suite);
  const why: string[] = [];
  const over = (cell: Cell | undefined, by: number) =>
    cell && engram.tokens > cell.tokens * by ? share(engram.tokens / cell.tokens) : undefined;
  const fresh = over(scratch, 1 + SAME);
  if (fresh) why.push(`read ${fresh} more prompt tokens than ${than}`);
  const before = over(previous, 1.1);
  if (before) why.push(`read ${before} more than 1.5.0`);
  const oldest = over(older, 1.1);
  if (oldest) why.push(`read ${oldest} more than 1.4.0`);
  const note = over(handoff, 1.1);
  if (note) why.push(`read ${note} more than with a written handoff`);
  if (engram.wallSeconds > scratch.wallSeconds * 1.1)
    why.push(`took ${share(engram.wallSeconds / scratch.wallSeconds)} longer than ${than}`);
  const others = new Map([
    [previous, "with 1.5.0"],
    [older, "with 1.4.0"],
    [handoff, "with a written handoff"],
  ]);
  const best = [...others.keys()].reduce<Cell>(
    (top, cell) => (cell && rate(cell) > rate(top) ? cell : top),
    scratch,
  );
  if (rate(engram) < rate(best)) {
    const who = others.get(best) ?? than;
    why.push(
      `passed ${engram.passed} of ${engram.runs}, against ${best.passed} of ${best.runs} ${who}`,
    );
  }
  return why;
}

/** Where the current round's engram did worse, one line per task and model. */
export function losses(runs: readonly ModelRun[]): readonly string[] {
  return SUITES.flatMap(({ id, label }) =>
    runs.flatMap((model) => {
      const why = shortfalls(id, model.suites[id] ?? {});
      return why.length ? [`${label}, ${model.short}: engram 1.6.0 ${why.join("; ")}.`] : [];
    }),
  );
}
