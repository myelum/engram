/**
 * Unit tests for Benchmarks section data invariants, ascending order,
 * exact 89% session reduction, and strict 0-based linear bar scaling.
 */

import { describe, expect, it } from "bun:test";
import {
  BENCHMARK_REPORT_URL,
  INDEXING_ROWS,
  linearBarPercent,
  percentReduction,
  RESUME_SESSION_BARS,
} from "./benchmark-data.ts";

describe("resume session comparison", () => {
  it("orders the three methods ascending by median prompt tokens with Engram second", () => {
    expect(RESUME_SESSION_BARS.map((bar) => bar.label)).toEqual([
      "Fresh written handoff",
      "Engram CLI",
      "Start from scratch",
    ]);
    expect(RESUME_SESSION_BARS.map((bar) => bar.tokens)).toEqual([14_812, 25_060, 230_617]);
    expect(RESUME_SESSION_BARS[1]?.isEngram).toBe(true);
    expect(RESUME_SESSION_BARS[0]?.isEngram).toBe(false);
    expect(RESUME_SESSION_BARS[2]?.isEngram).toBe(false);
  });

  it("matches the 89% token reduction claim vs starting from scratch", () => {
    const reduction = percentReduction(230_617, 25_060);
    expect(reduction).toBeCloseTo(89.13, 1);
    expect(Math.round(reduction)).toBe(89);
  });

  it("scales bars strictly linearly from zero without distortion", () => {
    const maxTokens = 230_617;
    expect(linearBarPercent(0, maxTokens)).toBe(0);
    expect(linearBarPercent(14_812, maxTokens)).toBeCloseTo(6.42, 2);
    expect(linearBarPercent(25_060, maxTokens)).toBeCloseTo(10.87, 2);
    expect(linearBarPercent(maxTokens, maxTokens)).toBe(100);
  });
});

describe("indexing table and report link", () => {
  it("contains both cold and repeat index measurements and links to the benchmark report", () => {
    expect(INDEXING_ROWS).toHaveLength(2);
    expect(INDEXING_ROWS[0]?.time).toBe("6.42 s");
    expect(INDEXING_ROWS[1]?.time).toBe("0.60 s median");
    expect(BENCHMARK_REPORT_URL).toContain("BENCHMARK-REPORT.md");
  });
});
