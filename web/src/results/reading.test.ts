import { describe, expect, it } from "bun:test";
import type { Arms, Cell, ModelRun } from "../lib/rounds.ts";
import { losses, reading, verdict } from "./reading.ts";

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

describe("the takeaway", () => {
  it("counts the models that read less and names the one that read more", () => {
    expect(reading("resume", [saves, costs])).toEqual({
      lead: "engram 1.6.0 read less than a fresh start on 1 of 2 models. On B it read 60% more.",
      detail: "It finished sooner on 1 of 2. It passed fewer on B (7/9 against 8/9).",
    });
  });

  it("says when nothing was saved, and when there are no runs", () => {
    const even = model("G", { engram: cell(100, 10, 9), scratch: cell(100, 10, 9) });
    expect(reading("resume", [even]).lead).toBe(
      "engram 1.6.0 did not read less than a fresh start on the one model that ran it.",
    );
    expect(reading("discovery", [saves]).lead).toBe("engram 1.6.0 has no runs of this task yet.");
  });

  it("says how much more every model read when none read less", () => {
    const worse = model("C", { engram: cell(152, 10, 9), scratch: cell(100, 10, 9) });
    const slightly = model("D", { engram: cell(106, 10, 9), scratch: cell(100, 10, 9) });
    expect(reading("resume", [worse, slightly]).lead).toBe(
      "engram 1.6.0 read more than a fresh start on both models, by 52% on C and 6% on D.",
    );
    expect(reading("resume", [worse, slightly]).detail).toStartWith(
      "It did not finish sooner on either of the 2 models.",
    );
  });

  it("says when a baseline's typical run ran into the time limit", () => {
    const stuck = model("E", { engram: cell(50, 60, 9), scratch: cell(100, 120, 0) });
    expect(reading("resume", [stuck]).detail).toBe(
      "It finished sooner on 1 of 1. It passed more runs on E (9/9 against 0/9). On E, half or more of the runs from scratch hit the 120 s limit.",
    );
  });

  it("states a single model's change in words", () => {
    expect(verdict(cell(54, 1, 1), cell(100, 1, 1), "resume")).toEqual({
      words: "46% fewer prompt tokens than from scratch",
      tone: "better",
    });
    expect(verdict(cell(103, 1, 1), cell(100, 1, 1), "resume").tone).toBe("same");
    expect(verdict(cell(54, 1, 1), cell(100, 1, 1), "relay").words).toBe(
      "46% fewer prompt tokens than with a notes file",
    );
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
      "Resume, F: engram 1.6.0 read 25% more than 1.4.0; passed 7 of 9, against 9 of 9 with 1.4.0.",
    ]);
  });

  it("lists every way engram did worse, one line per task and model", () => {
    expect(losses([saves, costs])).toEqual([
      "Resume, B: engram 1.6.0 read 60% more prompt tokens than from scratch; read 100% more than 1.5.0; read 78% more than with a written handoff; took 50% longer than from scratch; passed 7 of 9, against 9 of 9 with 1.5.0.",
    ]);
  });
});
