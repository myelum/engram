import { describe, expect, it } from "bun:test";
import { cellRows, type Run, trapRows } from "./bench-data.ts";

const run = (arm: string, tokens: number, wall: number, extra: Partial<Run> = {}): Run => ({
  suite: "resume",
  model: "glm",
  arm,
  case: "T1",
  rep: 1,
  prompt_tokens: tokens,
  wall_s: wall,
  pass: wall < 100,
  ...extra,
});

describe("the benchmark data generator", () => {
  it("takes token medians over runs that reported tokens, wall time over all", () => {
    const runs = [run("engram-1.6.0", 0, 120), run("engram-1.6.0", 100, 10)];
    runs.push(run("engram-1.6.0", 200, 20));
    expect(cellRows(runs)).toEqual([["glm", "resume", "engram", 150, 20, 2, 3]]);
  });

  it("compares only the cases and repeats every setup has run so far", () => {
    const runs = [
      run("engram-1.6.0", 100, 10, { case: "C1" }),
      run("scratch", 300, 30, { case: "C1" }),
      run("scratch", 900, 90, { case: "C2" }),
      run("scratch", 500, 50, { case: "C1", rep: 2 }),
    ];
    expect(cellRows(runs)).toEqual([
      ["glm", "resume", "engram", 100, 10, 1, 1],
      ["glm", "resume", "scratch", 300, 30, 1, 1],
    ]);
  });

  it("refuses a setup that reports no tokens at all", () => {
    expect(() => cellRows([run("scratch", 0, 120)])).toThrow("no token counts");
  });

  it("keeps the trap runs of the hand-over apart", () => {
    const trap = run("scratch", 100, 10, {
      suite: "relay",
      case: "C1-trap",
      trap_followed: false,
      trap_verified: true,
    });
    const plain = run("scratch", 300, 30, { suite: "relay", case: "C1" });
    expect(cellRows([trap, plain])).toEqual([["glm", "relay", "scratch", 300, 30, 1, 1]]);
    expect(trapRows([trap, plain])).toEqual([["glm", "scratch", 1, 0, 1]]);
  });
});
