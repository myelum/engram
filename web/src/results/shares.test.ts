import { describe, expect, it } from "bun:test";
import type { Arms, Cell, ModelRun } from "../lib/rounds.ts";
import { barOf, ratioOf, reachOf, rowsOf, swing } from "./shares.ts";

const cell = (tokens: number, wallSeconds: number): Cell => ({
  tokens,
  wallSeconds,
  passed: 1,
  runs: 1,
});

const model = (resume: Arms): ModelRun => ({
  key: "m",
  name: "M",
  short: "M",
  version: "1.6.0",
  suites: { resume },
});

describe("the rows of the bars", () => {
  const arms: Arms = {
    engram: cell(50, 10),
    previous: cell(80, 15),
    older: cell(90, 18),
    handoff: cell(150, 30),
    scratch: cell(100, 20),
  };

  it("keeps one row a setup, newest engram first, and leaves out the oldest", () => {
    expect(rowsOf(model(arms), "resume").map((row) => row.arm.id)).toEqual([
      "engram",
      "previous",
      "handoff",
      "scratch",
    ]);
  });

  it("has no rows without engram or without a baseline", () => {
    expect(rowsOf(model({ engram: cell(1, 1) }), "resume")).toEqual([]);
    expect(rowsOf(model({ scratch: cell(1, 1) }), "resume")).toEqual([]);
    expect(rowsOf(model(arms), "coding")).toEqual([]);
  });
});

describe("the length of a bar", () => {
  it("puts the baseline's line at the same place on every bar", () => {
    const base = cell(100, 20);
    const rows = rowsOf(
      model({ engram: cell(50, 10), handoff: cell(250, 30), scratch: base }),
      "resume",
    );
    const reach = reachOf(rows, base);
    expect(reach).toBe(2.5);
    for (const ratio of [0.5, 1, 2.5]) expect(barOf(ratio, reach).line).toBeCloseTo(0.4, 6);
  });

  it("never reaches less than a quarter past the line", () => {
    const base = cell(100, 20);
    const rows = rowsOf(model({ engram: cell(50, 10), scratch: base }), "resume");
    expect(reachOf(rows, base)).toBe(1.25);
  });

  it("stops a bar that beat the baseline short of the line, and draws the excess of one that did not", () => {
    expect(barOf(0.5, 2)).toEqual({ line: 0.5, fill: 0.25, over: 0 });
    expect(barOf(1.5, 2)).toEqual({ line: 0.5, fill: 0.5, over: 0.25 });
  });

  it("measures time against time and tokens against tokens", () => {
    expect(ratioOf(cell(50, 40), cell(100, 20), "tokens")).toBe(0.5);
    expect(ratioOf(cell(50, 40), cell(100, 20), "time")).toBe(2);
  });

  it("caps the overview strip's swing at the width of one side", () => {
    expect(swing(0.54)).toBeCloseTo(0.46, 6);
    expect(swing(1.6)).toBeCloseTo(0.6, 6);
    expect(swing(3)).toBe(1);
  });
});
