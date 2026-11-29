/**
 * Unit tests for Benchmarks section data invariants across v1.0, v1.3, and v1.4
 * (Qwen 4 Max, DeepSeek v4.1 Flash, Gemini 4 Neon Medium), mathematical Pareto frontier
 * computation, plain scenario labels (no T1/T2/T3), and 0-based linear bar scaling.
 */

import { describe, expect, it } from "bun:test";
import {
  BENCHMARK_EXPERIMENTS,
  BENCHMARK_REPORT_URL,
  computeParetoFrontier,
  DEFAULT_EXPERIMENT_ID,
  EVOLUTION_PARETO_POINTS,
  getExperiment,
  INDEXING_ROWS,
  linearBarPercent,
  niceAxisMax,
  percentReduction,
} from "./benchmark-data.ts";

describe("release progression datasets (v1.0 -> v1.3 -> v1.4)", () => {
  it("preserves all five measured experiments and keeps every bar list strictly ascending", () => {
    expect(BENCHMARK_EXPERIMENTS.map((exp) => exp.id)).toEqual([
      "v1.4-qwen4",
      "v1.4-deepseek",
      "v1.4-neon",
      "v1.3-deepseek",
      "v1.0-deepseek",
    ]);

    for (const exp of BENCHMARK_EXPERIMENTS) {
      expect(exp.bars).toHaveLength(3);
      const [first, second, third] = exp.bars;
      expect(first?.tokens ?? 0).toBeLessThanOrEqual(second?.tokens ?? 0);
      expect(second?.tokens ?? 0).toBeLessThanOrEqual(third?.tokens ?? 0);
      expect(exp.bars.filter((bar) => bar.isEngram)).toHaveLength(1);
      expect(exp.scenarios).toHaveLength(3);
      for (const sc of exp.scenarios) {
        expect(sc.name).not.toMatch(/\bT[123]\b/);
        expect(sc.requirement.length).toBeGreaterThan(30);
      }
    }
  });

  it("defaults to v1.4 Qwen 4 Max and preserves exact reductions across models and versions", () => {
    const qwen = getExperiment(DEFAULT_EXPERIMENT_ID);
    expect(qwen.id).toBe("v1.4-qwen4");
    expect(Math.round(percentReduction(qwen.scratchTokens, qwen.engramTokens))).toBe(68);
    expect(Math.round(percentReduction(qwen.handoffTokens, qwen.engramTokens))).toBe(64);

    const ds14 = getExperiment("v1.4-deepseek");
    expect(Math.round(percentReduction(ds14.scratchTokens, ds14.engramTokens))).toBe(52);

    const neon14 = getExperiment("v1.4-neon");
    expect(Math.round(percentReduction(neon14.scratchTokens, neon14.engramTokens))).toBe(36);

    const ds13 = getExperiment("v1.3-deepseek");
    expect(Math.round(percentReduction(ds13.scratchTokens, ds13.engramTokens))).toBe(77);

    const ds10 = getExperiment("v1.0-deepseek");
    expect(ds10.bars[0]?.label).toBe("Fresh written handoff");
    expect(ds10.bars[1]?.isEngram).toBe(true);
    expect(Math.round(percentReduction(ds10.scratchTokens, ds10.engramTokens))).toBe(89);
  });

  it("scales bars strictly linearly from zero without distortion", () => {
    const maxTokens = 19_440;
    expect(linearBarPercent(0, maxTokens)).toBe(0);
    expect(linearBarPercent(6_150, maxTokens)).toBeCloseTo(31.64, 2);
    expect(linearBarPercent(16_965, maxTokens)).toBeCloseTo(87.27, 2);
    expect(linearBarPercent(maxTokens, maxTokens)).toBe(100);
  });
});

describe("Pareto efficiency frontier math", () => {
  it("computes the exact non-dominated frontier for Qwen 4 Max, v1.0, and evolution views", () => {
    const qwenFrontier = computeParetoFrontier(getExperiment("v1.4-qwen4").paretoPoints);
    expect(qwenFrontier.map((p) => p.id)).toEqual(["q4-c-t2"]);
    expect(qwenFrontier[0]?.arm).toBe("engram");

    const v10Frontier = computeParetoFrontier(getExperiment("v1.0-deepseek").paretoPoints);
    expect(v10Frontier.map((p) => p.id)).toEqual(["ds10-a"]);
    expect(v10Frontier[0]?.arm).toBe("handoff");

    const evoFrontier = computeParetoFrontier(EVOLUTION_PARETO_POINTS);
    expect(evoFrontier.map((p) => p.id)).toEqual(["evo-v14-qwen4", "evo-v13-ds"]);
  });

  it("produces clean 0-based round axis ceilings", () => {
    expect(niceAxisMax(49_573)).toBe(60_000);
    expect(niceAxisMax(38.58)).toBe(50);
    expect(niceAxisMax(19_440)).toBe(24_000);
  });
});

describe("v1.4 indexing table and report link", () => {
  it("contains cold index, warm repeat index, and scoped brief latency from 1.4.0", () => {
    expect(INDEXING_ROWS).toHaveLength(3);
    expect(INDEXING_ROWS[0]?.time).toBe("5.88 s");
    expect(INDEXING_ROWS[1]?.time).toBe("0.47 s median");
    expect(INDEXING_ROWS[2]?.time).toBe("31.0 ms median");
    expect(BENCHMARK_REPORT_URL).toContain("BENCHMARK-REPORT.md");
  });
});
