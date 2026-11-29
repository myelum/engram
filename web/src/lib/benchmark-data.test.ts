/**
 * Unit tests for Benchmarks section data invariants, ascending order,
 * exact v1.3 session reductions, and strict 0-based linear bar scaling.
 */

import { describe, expect, it } from "bun:test";
import {
  BENCHMARK_REPORT_URL,
  INDEXING_ROWS,
  linearBarPercent,
  percentReduction,
  RESUME_SESSION_BARS,
} from "./benchmark-data.ts";

describe("v1.3 resume session comparison", () => {
  it("orders the three methods ascending by median prompt tokens with Engram first", () => {
    expect(RESUME_SESSION_BARS.map((bar) => bar.label)).toEqual([
      "Engram CLI (resume)",
      "Start from scratch",
      "Written handoff",
    ]);
    expect(RESUME_SESSION_BARS.map((bar) => bar.tokens)).toEqual([10_479, 45_313, 52_096]);
    expect(RESUME_SESSION_BARS[0]?.isEngram).toBe(true);
    expect(RESUME_SESSION_BARS[1]?.isEngram).toBe(false);
    expect(RESUME_SESSION_BARS[2]?.isEngram).toBe(false);
  });

  it("matches the 77% reduction vs starting from scratch and 80% vs re-verified written handoff", () => {
    const vsScratch = percentReduction(45_313, 10_479);
    const vsHandoff = percentReduction(52_096, 10_479);
    expect(Math.round(vsScratch)).toBe(77);
    expect(Math.round(vsHandoff)).toBe(80);
  });

  it("scales bars strictly linearly from zero without distortion", () => {
    const maxTokens = 52_096;
    expect(linearBarPercent(0, maxTokens)).toBe(0);
    expect(linearBarPercent(10_479, maxTokens)).toBeCloseTo(20.11, 2);
    expect(linearBarPercent(45_313, maxTokens)).toBeCloseTo(86.98, 2);
    expect(linearBarPercent(maxTokens, maxTokens)).toBe(100);
  });
});

describe("indexing table and report link", () => {
  it("contains both cold and repeat index measurements from the 1.3.0 run", () => {
    expect(INDEXING_ROWS).toHaveLength(2);
    expect(INDEXING_ROWS[0]?.time).toBe("6.09 s");
    expect(INDEXING_ROWS[1]?.time).toBe("0.48 s median");
    expect(BENCHMARK_REPORT_URL).toContain("BENCHMARK-REPORT.md");
  });
});
