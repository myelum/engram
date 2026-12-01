/** The numbers written into index.html must follow the data modules they come from. */

import { describe, expect, it } from "bun:test";
import type { MemoryKind } from "../server/types.ts";
import { INDEXING_ROWS } from "./lib/benchmark-data.ts";
import { computeHeatAtDay, HEAT_FLOOR } from "./lib/heat-model.ts";
import { getReleaseSuite, type ReleaseArm, releaseResult } from "./lib/release-benchmark-data.ts";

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

describe("the headline figures", () => {
  const row = (suite: "resume" | "coding", arm: ReleaseArm) => {
    const found = releaseResult(getReleaseSuite(suite), arm);
    if (!found) throw new Error(`no ${arm} row in ${suite}`);
    return found;
  };
  const saved = (suite: "resume" | "coding") =>
    Math.round((1 - row(suite, "engram").tokens / row(suite, "scratch").tokens) * 100);

  it("states the token savings against starting from scratch", () => {
    expect(page).toContain(`to resume a task</dt><dd>${saved("resume")}%</dd>`);
    expect(page).toContain(`to fix a real bug</dt><dd>${saved("coding")}%</dd>`);
  });

  it("states the pass counts, losses included", () => {
    const resume = row("resume", "engram");
    const scratch = row("resume", "scratch");
    expect(page).toContain(
      `against ${scratch.passed}/${scratch.runs} from scratch</dt><dd>${resume.passed}/${resume.runs}</dd>`,
    );
    const coding = row("coding", "engram");
    expect(page).toContain(
      `it passed ${coding.passed} of ${coding.runs} runs and from scratch passed ${row("coding", "scratch").passed}.`,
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
