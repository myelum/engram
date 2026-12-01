import { describe, expect, it } from "bun:test";
import type { Arms, Cell, ModelRun } from "../lib/rounds.ts";
import { delta, facts, factsOf, losses, trapLosses } from "./reading.ts";

const cell = (tokens: number, wallSeconds: number, passed: number): Cell => ({
  tokens,
  wallSeconds,
  passed,
  runs: 9,
});

const model = (short: string, resume: Arms): ModelRun => ({
  key: short,
  name: short,
  short,
  version: "1.6.0",
  suites: { resume },
});

const saves = model("A", { engram: cell(50, 10, 9), scratch: cell(100, 20, 9) });
const costs = model("B", {
  engram: cell(160, 30, 7),
  previous: cell(80, 25, 9),
  handoff: cell(90, 20, 8),
  scratch: cell(100, 20, 8),
});

describe("the picked model's answers", () => {
  it("says what engram changed in tokens, time and passed runs", () => {
    const base = cell(15_572, 35.8, 8);
    expect(facts({ engram: cell(8_397, 17.7, 9), base, suite: "resume", limit: 120 })).toEqual([
      { label: "Tokens read", big: "46% less", small: "8,397 instead of 15,572", tone: "better" },
      { label: "Time taken", big: "51% less", small: "17.7 s instead of 35.8 s", tone: "better" },
      { label: "Runs passed", big: "9 of 9", small: "From scratch: 8 of 9", tone: "better" },
    ]);
  });

  it("says the losses as plainly, and when a typical run hit the limit", () => {
    const answers = facts({
      engram: cell(160, 120, 7),
      base: cell(100, 80, 9),
      suite: "relay",
      limit: 120,
    });
    expect(answers.map((a) => [a.big, a.tone])).toEqual([
      ["60% more", "worse"],
      ["50% more", "worse"],
      ["7 of 9", "worse"],
    ]);
    expect(answers[1]?.small).toBe("120 s (the limit) instead of 80.0 s");
    expect(answers[2]?.small).toBe("Notes file: 9 of 9");
  });

  it("calls a change within a twentieth the same", () => {
    const answers = factsOf(
      model("C", { engram: cell(103, 20, 9), scratch: cell(100, 20, 9) }),
      "resume",
    );
    expect(answers?.map((a) => [a.big, a.tone])).toEqual([
      ["Same", "same"],
      ["Same", "same"],
      ["9 of 9", "same"],
    ]);
  });

  it("has none for a task the model did not run", () => {
    expect(factsOf(saves, "coding")).toBeUndefined();
  });

  it("puts a signed number on each model button", () => {
    expect(delta(cell(54, 1, 1), cell(100, 1, 1))).toEqual({ text: "−46%", tone: "better" });
    expect(delta(cell(160, 1, 1), cell(100, 1, 1))).toEqual({ text: "+60%", tone: "worse" });
    expect(delta(cell(103, 1, 1), cell(100, 1, 1))).toEqual({ text: "same", tone: "same" });
  });
});

describe("the losses", () => {
  it("counts the version two releases back too", () => {
    const aged = model("F", {
      engram: cell(100, 10, 7),
      previous: cell(100, 10, 7),
      older: cell(80, 10, 9),
      scratch: cell(100, 10, 7),
    });
    expect(losses([aged])).toEqual([
      "F, resume: read 25% more than 1.4.0; passed 7 of 9 (with 1.4.0: 9 of 9).",
    ]);
  });

  it("lists every way engram did worse, one line per task and model", () => {
    expect(losses([saves, costs])).toEqual([
      "B, resume: read 60% more than from scratch, 100% more than 1.5.0 and 78% more than with a written handoff; 50% slower than from scratch, 20% slower than 1.5.0 and 50% slower than with a written handoff; passed 7 of 9 (with 1.5.0: 9 of 9).",
    ]);
  });

  it("uses the same margin as the answers, against every setup", () => {
    const near = model("H", {
      engram: cell(107, 20, 9),
      previous: cell(100, 20, 9),
      handoff: cell(107, 18.7, 9),
      scratch: cell(107, 20, 9),
    });
    expect(losses([near])).toEqual([
      "H, resume: read 7% more than 1.5.0; 7% slower than with a written handoff.",
    ]);
  });

  it("counts a followed false note as a loss", () => {
    const traps = [
      ["A", "engram", 3, 1, 2],
      ["A", "scratch", 3, 2, 0],
      ["B", "engram", 3, 0, 3],
    ] as const;
    expect(trapLosses(traps, [saves, costs])).toEqual([
      "A, hand over: followed the planted false note in 1 of 3 runs.",
    ]);
  });
});
