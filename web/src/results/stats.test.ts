import { describe, expect, it } from "bun:test";
import { CELLS, RUNS } from "./bench.generated.ts";
import {
  compact,
  domainOf,
  heatOf,
  losses,
  lossLine,
  pct,
  progression,
  rowsOf,
  smallCells,
  tileOf,
} from "./stats.ts";

describe("the headline tiles", () => {
  it("state the newest release's median change and every pass, losses included", () => {
    expect(tileOf("discovery")).toEqual({
      suite: "discovery",
      change: -44.4,
      passed: 48,
      runs: 48,
      models: 4,
      versus: { name: "from scratch", passed: 47 },
    });
    expect(tileOf("resume")).toMatchObject({
      change: -42.4,
      passed: 34,
      runs: 36,
      versus: { name: "written handoff", passed: 29 },
    });
    expect(tileOf("coding")).toMatchObject({
      change: -37.2,
      passed: 20,
      runs: 24,
      versus: { name: "from scratch", passed: 16 },
    });
    expect(pct(tileOf("discovery").change)).toBe("−44%");
  });
});

describe("the strip plot rows", () => {
  it("draws every run of every setup, the matched cut, with no trap run", () => {
    const counts = Object.fromEntries(
      ["resume", "discovery", "coding", "relay"].map((s) => [
        s,
        rowsOf(s as "resume", "all").map((row) => row.runs.length),
      ]),
    );
    expect(counts).toEqual({
      resume: [36, 36, 36, 36, 36],
      discovery: [48, 48, 48, 48],
      coding: [24, 24, 24, 24, 24],
      relay: [18, 18, 18],
    });
  });

  it("matches the per-model medians and passes of the matched cut", () => {
    for (const cell of CELLS.filter((c) => !c.lowN)) {
      const row = rowsOf(cell.suite, cell.model).find((r) => r.arm === cell.arm);
      // The audit rounds half-token medians to whole tokens.
      expect([cell.model, cell.suite, cell.arm, Math.round(row?.median ?? 0), row?.passed]).toEqual(
        [cell.model, cell.suite, cell.arm, cell.tokens, cell.passed],
      );
    }
  });

  it("keeps engram to the right of the notes file on Hand over", () => {
    const [notes, , engram] = rowsOf("relay", "all");
    expect(notes?.name).toBe("Notes file");
    expect(engram?.median ?? 0).toBeGreaterThan(notes?.median ?? 0);
  });

  it("shares one axis per task across models", () => {
    const [lo, hi] = domainOf("resume");
    for (const [, suite, , tokens] of RUNS.filter(([, s]) => s === "resume")) {
      expect(suite).toBe("resume");
      expect(tokens).toBeGreaterThanOrEqual(lo);
      expect(tokens).toBeLessThanOrEqual(hi);
    }
  });
});

describe("the release progression", () => {
  it("compares releases within the one round, oldest first", () => {
    const [find, , , relay] = progression(["discovery", "resume", "coding", "relay"]);
    expect(find?.steps.map((s) => Math.round(s.change))).toEqual([216, 12, -44]);
    expect(relay?.steps.map((s) => s.arm)).toEqual(["engram-1.6.0"]);
  });
});

describe("wins and losses", () => {
  it("names the two biggest losses: Hy4 resuming and Hand over on DeepSeek and GLM", () => {
    expect(losses(3).map((c) => `${c.model}/${c.suite}`)).toEqual([
      "hy4/resume",
      "deepseek/relay",
      "glm/relay",
    ]);
    expect(lossLine(3)).toBe(
      "Biggest losses: Hy4 on Resume (+60%), DeepSeek v4.1 Flash on Hand over (+50%) and GLM 5.3 on Hand over (+44%), each against its own baseline.",
    );
  });

  it("keeps the one-run cell out of the charts but in the data", () => {
    expect(smallCells().map((c) => `${c.model}/${c.suite}/${c.runs}`)).toContain("hy4/relay/1");
    expect(RUNS.some(([m, s]) => m === "hy4" && s === "relay")).toBe(false);
    expect(heatOf("hy4", "relay")?.lowN).toBe(true);
  });

  it("puts a setup's passes beside its baseline's", () => {
    expect(heatOf("muse", "coding")).toMatchObject({ passed: 5, basePassed: 6 });
  });
});

describe("formatting", () => {
  it("writes tokens short and changes signed", () => {
    expect([950, 5_000, 8_397, 12_647.5, 347_371, 1_000_000, 1_096_648].map(compact)).toEqual([
      "950",
      "5k",
      "8.4k",
      "13k",
      "347k",
      "1M",
      "1.1M",
    ]);
    expect([215.7, -0.4, 43.8].map(pct)).toEqual(["+216%", "0%", "+44%"]);
  });
});
