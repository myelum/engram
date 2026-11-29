/**
 * Unit tests for the 105-run identical-task ablation (`v1.0 boot` -> `v1.3 resume` -> `v1.4 brief`),
 * preserved historical `v1.0` static baseline, Pareto frontier math, and 0-based linear bar scaling.
 */

import { describe, expect, it } from "bun:test";
import {
  ABLATION_EVOLUTION_POINTS,
  BENCHMARK_DATASETS,
  BENCHMARK_REPORT_URL,
  computeParetoFrontier,
  DEFAULT_DATASET_ID,
  getDataset,
  IDENTICAL_TASK_ROWS,
  INDEXING_ROWS,
  linearBarPercent,
  niceAxisMax,
  percentReduction,
} from "./benchmark-data.ts";
import { CODING_DATASETS, CODING_SCENARIOS, getCodingDataset } from "./coding-benchmark-data.ts";

describe("105-run identical-task ablation datasets", () => {
  it("preserves all three identical-task models plus historical v1.0 baseline in ascending bar order", () => {
    expect(BENCHMARK_DATASETS.map((ds) => ds.id)).toEqual([
      "qwen4",
      "deepseek",
      "neon",
      "v1.0-static",
    ]);

    for (const ds of BENCHMARK_DATASETS) {
      for (let i = 1; i < ds.bars.length; i += 1) {
        expect(ds.bars[i - 1]?.tokens ?? 0).toBeLessThanOrEqual(ds.bars[i]?.tokens ?? 0);
      }
      expect(ds.bars.filter((bar) => bar.kind === "engram-latest")).toHaveLength(1);
      expect(ds.scenarios).toHaveLength(3);
      for (const sc of ds.scenarios) {
        expect(sc.name).not.toMatch(/\bT[123]\b/);
        expect(sc.requirement.length).toBeGreaterThan(30);
      }
    }
  });

  it("shows strict monotonic token reduction v1.0 -> v1.3 -> v1.4 on every model", () => {
    expect(IDENTICAL_TASK_ROWS).toHaveLength(3);
    const totalRuns = IDENTICAL_TASK_ROWS.reduce((acc, r) => acc + r.runsCount, 0);
    expect(totalRuns).toBe(105);

    for (const row of IDENTICAL_TASK_ROWS) {
      expect(row.v14Tokens).toBeLessThan(row.v13Tokens);
      expect(row.v13Tokens).toBeLessThan(row.v10Tokens);
      expect(row.v14Tokens).toBeLessThan(row.handoffTokens);
      expect(row.v14Tokens).toBeLessThan(row.scratchTokens);
    }

    const qwen = IDENTICAL_TASK_ROWS[0];
    const ds = IDENTICAL_TASK_ROWS[1];
    const neon = IDENTICAL_TASK_ROWS[2];
    expect(Math.round(percentReduction(qwen?.v10Tokens ?? 0, qwen?.v14Tokens ?? 0))).toBe(87);
    expect(Math.round(percentReduction(ds?.v10Tokens ?? 0, ds?.v14Tokens ?? 0))).toBe(75);
    expect(Math.round(percentReduction(neon?.v10Tokens ?? 0, neon?.v14Tokens ?? 0))).toBe(35);
  });

  it("scales bars strictly linearly from zero without distortion", () => {
    const qwen = getDataset(DEFAULT_DATASET_ID);
    expect(qwen.id).toBe("qwen4");
    const maxTokens = 48_545;
    expect(linearBarPercent(0, maxTokens)).toBe(0);
    expect(linearBarPercent(6_150, maxTokens)).toBeCloseTo(12.67, 2);
    expect(linearBarPercent(maxTokens, maxTokens)).toBe(100);
  });
});

describe("Pareto efficiency frontier math", () => {
  it("computes exact non-dominated frontiers on model and cross-model evolution views", () => {
    expect(computeParetoFrontier(getDataset("qwen4").paretoPoints).map((p) => p.id)).toEqual([
      "q4-v14",
    ]);
    expect(computeParetoFrontier(getDataset("deepseek").paretoPoints).map((p) => p.id)).toEqual([
      "ds-v14",
    ]);
    expect(computeParetoFrontier(getDataset("neon").paretoPoints).map((p) => p.id)).toEqual([
      "n-v14",
      "n-v13",
    ]);
    expect(computeParetoFrontier(getDataset("v1.0-static").paretoPoints).map((p) => p.id)).toEqual([
      "s10-hand",
    ]);
    expect(computeParetoFrontier(ABLATION_EVOLUTION_POINTS).map((p) => p.id)).toEqual([
      "evo-q4-v14",
    ]);
  });

  it("produces clean 0-based round axis ceilings", () => {
    expect(niceAxisMax(73_417)).toBe(100_000);
    expect(niceAxisMax(48_545)).toBe(60_000);
    expect(niceAxisMax(88.52)).toBe(100);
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

describe("30-run end-to-end Rust coding benchmark", () => {
  it("covers all three models in ascending bar order with Engram lowest on tokens", () => {
    expect(CODING_DATASETS.map((ds) => ds.id)).toEqual(["deepseek", "qwen4", "neon"]);
    expect(CODING_DATASETS.reduce((acc, ds) => acc + ds.runsCount, 0)).toBe(30);
    expect(CODING_SCENARIOS).toHaveLength(2);

    for (const ds of CODING_DATASETS) {
      expect(ds.bars).toHaveLength(3);
      for (let i = 1; i < ds.bars.length; i += 1) {
        expect(ds.bars[i - 1]?.tokens ?? 0).toBeLessThanOrEqual(ds.bars[i]?.tokens ?? 0);
      }
      expect(ds.bars[0]?.kind).toBe("engram-latest");
      expect(computeParetoFrontier(ds.paretoPoints)[0]?.arm).toBe("engram-v14");
    }

    const ds = getCodingDataset("deepseek");
    expect(Math.round(percentReduction(ds.scratchTokens, ds.engramTokens))).toBe(54);
    const qwen = getCodingDataset("qwen4");
    expect(Math.round(percentReduction(qwen.scratchTokens, qwen.engramTokens))).toBe(50);
  });
});
