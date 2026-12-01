/** The numbers written into index.html must follow the data modules they come from. */

import { describe, expect, it } from "bun:test";
import type { MemoryKind } from "../server/types.ts";
import { INDEXING_ROWS } from "./lib/benchmark-data.ts";
import { computeHeatAtDay, HEAT_FLOOR } from "./lib/heat-model.ts";
import { getReleaseSuite, type ReleaseArm, releaseResult } from "./lib/release-benchmark-data.ts";
import {
  type ArmId,
  type Cell,
  CURRENT,
  MODEL_RUNS,
  medianSaving,
  passTotal,
  RUNS16_DONE,
  RUNS16_PLANNED,
  type SuiteId,
} from "./lib/rounds.ts";

const page = await Bun.file(new URL("../index.html", import.meta.url)).text();

/** Width of the "how long a note stays" axis, in days. */
const AXIS_DAYS = 540;

const SHELF_KINDS: readonly (readonly [string, MemoryKind])[] = [
  ["Rule", "invariant"],
  ["Decision", "decision"],
  ["Finding", "finding"],
  ["Open blocker", "blocker"],
  ["File pointer", "file"],
];

/** The last whole minute, in days, at which an unpinned note of this kind is still sent. */
function daysInBriefing(kind: MemoryKind): number {
  const note = {
    id: kind,
    kind,
    initialAgeDays: 0,
    pinned: false,
    tokens: 1,
    text: "",
    evidence: "",
  };
  let low = 0;
  let high = AXIS_DAYS * 1440;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (computeHeatAtDay(note, mid / 1440) >= HEAT_FLOOR) low = mid;
    else high = mid - 1;
  }
  return low / 1440;
}

describe("the briefing shelf", () => {
  it("gives each kind of note the time the heat model allows", () => {
    for (const [name, kind] of SHELF_KINDS) {
      const days = Math.round(daysInBriefing(kind));
      const share = days / AXIS_DAYS;
      const row = page.match(
        new RegExp(
          `<li style="--t:([\\d.]+)" title="Up to (\\d+) days"><p><b>${name}</b>.*?--d:([\\d.]+)%`,
        ),
      );
      expect([name, row?.[2]]).toEqual([name, String(days)]);
      expect(Number(row?.[1])).toBeCloseTo(share, 3);
      expect(Number(row?.[3])).toBeCloseTo(share * 100, 1);
    }
  });
});

/** One setup's medians for one model and task; throws when the data lacks it. */
function cellOf(model: string, suite: SuiteId, arm: ArmId): Cell {
  const cell = MODEL_RUNS.find((m) => m.key === model)?.suites[suite]?.[arm];
  if (!cell) throw new Error(`no ${arm} runs of ${suite} for ${model}`);
  return cell;
}

describe("what the headline medians hide", () => {
  it("names the model that read more and the setups that passed as much or more", () => {
    const reads = (model: string) =>
      cellOf(model, "resume", "engram").tokens / cellOf(model, "resume", "scratch").tokens;
    // The sentence names Hy4 as the one model that read more.
    expect(reads("hy4")).toBeGreaterThan(1.05);
    for (const { key } of CURRENT) if (key !== "hy4") expect(reads(key)).toBeLessThanOrEqual(1.05);
    expect(page).toContain(`Resuming, Hy4 read ${Math.round((reads("hy4") - 1) * 100)}% more`);
    const [resumed, runs] = passTotal("resume", "engram");
    expect(passTotal("resume", "scratch")[0]).toBe(resumed);
    expect(passTotal("resume", "previous")[0]).toBeGreaterThan(resumed);
    expect(passTotal("resume", "older")[0]).toBeGreaterThan(resumed);
    expect(page).toContain(
      `engram passed ${resumed} of ${runs} runs, as many as from scratch but fewer than 1.5.0 (${passTotal("resume", "previous")[0]}) and 1.4.0 (${passTotal("resume", "older")[0]}).`,
    );
    const [noted, fixes] = passTotal("coding", "handoff");
    expect(page).toContain(`A written handoff passed ${noted} of ${fixes} bug fixes.`);
  });

  it("says the round is still running until it is done", () => {
    expect(page.includes("round still running")).toBe(RUNS16_DONE < RUNS16_PLANNED);
  });

  it("keeps the earlier round's losses, as its data shows them", () => {
    const [older, newer] = (["previous", "engram"] as const).map((arm) =>
      cellOf("deepseek-15", "coding", arm),
    );
    expect(older?.tokens).toBeLessThan(newer?.tokens ?? 0);
    expect(older?.wallSeconds).toBeLessThan(newer?.wallSeconds ?? 0);
    expect(page).toContain(
      "1.4.0 read fewer tokens and finished sooner than 1.5.0 on DeepSeek bug fixes",
    );
    const find = (model: string, arm: ArmId) => cellOf(model, "discovery", arm).tokens;
    expect(find("deepseek-15", "engram")).toBeLessThan(find("deepseek-15", "scratch"));
    expect(find("qwen-15", "engram")).toBeGreaterThan(find("qwen-15", "scratch"));
    expect(page).toContain("engram read fewer tokens with DeepSeek, slightly more with Qwen");
  });

  it("states the largest number of runs in a cell", () => {
    const runs = MODEL_RUNS.flatMap((m) =>
      Object.values(m.suites).flatMap((arms) => Object.values(arms).map((cell) => cell.runs)),
    );
    expect(page).toContain(`at most ${Math.max(...runs)} runs per model, task and setup`);
  });
});

describe("the headline figures", () => {
  it("states the token savings against starting from scratch", () => {
    expect(medianSaving("resume")).toBeGreaterThan(0);
    expect(medianSaving("coding")).toBeGreaterThan(0);
    expect(page).toContain(`to resume a task</dt><dd>${medianSaving("resume")}%</dd>`);
    expect(page).toContain(`to fix a real bug</dt><dd>${medianSaving("coding")}%</dd>`);
  });

  it("states the pass counts, losses included", () => {
    const [fixed, fixRuns] = passTotal("coding", "engram");
    const [fresh, freshRuns] = passTotal("coding", "scratch");
    expect(page).toContain(
      `against ${fresh}/${freshRuns} from scratch</dt><dd>${fixed}/${fixRuns}</dd>`,
    );
  });

  it("states the number of models and the earlier round's bug fixes", () => {
    expect(new Set(MODEL_RUNS.map((model) => model.name)).size).toBe(5);
    expect(page).toContain("Five models in two rounds");
    const fixes = (arm: ReleaseArm) => releaseResult(getReleaseSuite("coding"), arm)?.passed;
    expect(page).toContain(
      `1.5.0 passed ${fixes("engram")} of 12 bug fixes; 1.4.0 passed ${fixes("previous")} and a fresh start ${fixes("scratch")}.`,
    );
  });

  it("states the indexing and brief times", () => {
    for (const { time } of INDEXING_ROWS) {
      const [value = "", unit = ""] = time.split(" ");
      expect(page).toContain(
        `<dd>${Number(value) >= 10 ? Math.round(Number(value)) : value}<small>${unit}</small></dd>`,
      );
    }
  });
});
