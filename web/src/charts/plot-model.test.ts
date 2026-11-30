/** The Pareto scatter is drawn at its true size, from phone to desktop. */

import { describe, expect, it } from "bun:test";
import {
  RELEASE_SUITES,
  type ReleaseSuiteId,
  releaseModelResults,
} from "../lib/release-benchmark-data.ts";
import {
  overlaps,
  plotFrame,
  plotLayout,
  pointAt,
  SHORT_ARMS,
  tooltipAfterPointer,
} from "./plot-model.ts";

const WIDTHS = [280, 316, 360, 560, 760, 1080];

const layout = (suite: ReleaseSuiteId, width: number) =>
  plotLayout(releaseModelResults(suite), plotFrame(width));

const layouts = () =>
  WIDTHS.flatMap((width) =>
    RELEASE_SUITES.map((suite) => ({ name: `${suite.id} ${width}`, ...layout(suite.id, width) })),
  );

const frontierIds = (suite: ReleaseSuiteId) =>
  layout(suite, 760)
    .points.filter((p) => p.onFrontier)
    .map((p) => p.id)
    .sort();

describe("plot model", () => {
  it("finds each model's own frontier from its data", () => {
    expect(frontierIds("resume")).toEqual(["deepseek-engram", "deepseek-handoff", "qwen-engram"]);
    expect(frontierIds("discovery")).toEqual([
      "deepseek-engram",
      "deepseek-scratch",
      "qwen-scratch",
    ]);
    expect(frontierIds("coding")).toEqual(["deepseek-previous", "qwen-engram"]);
  });

  it("starts every handoff and scratch label with the name the legend maps", () => {
    for (const { points } of layouts()) {
      for (const p of points.filter((p) => p.arm === "handoff" || p.arm === "scratch")) {
        expect(p.text.startsWith(SHORT_ARMS[p.arm][1])).toBe(true);
      }
    }
  });

  it("places tokens on a log scale", () => {
    const { xTicks } = layout("resume", 1080);
    const at = (value: number) => xTicks.find((tick) => tick.value === value)?.at ?? Number.NaN;
    expect(at(20_000) - at(10_000)).toBeCloseTo(at(40_000) - at(20_000), 6);
  });

  it("gives every label its own space inside the axes", () => {
    for (const { name, frame, points } of layouts()) {
      for (const [i, point] of points.entries()) {
        expect(`${name} ${point.id} ${point.clear}`).toBe(`${name} ${point.id} true`);
        expect(point.label.x).toBeGreaterThanOrEqual(frame.left);
        expect(point.label.x + point.label.width).toBeLessThanOrEqual(frame.width - frame.right);
        for (const other of points.slice(i + 1)) {
          expect(overlaps(point.label, other.label)).toBe(false);
        }
      }
    }
  });

  it("keeps labels off the frontier line", () => {
    for (const { name, points, frontierSegments } of layouts()) {
      const crossed = points.filter((p) => frontierSegments.some((s) => overlaps(p.label, s)));
      expect(`${name}: ${crossed.map((p) => p.id).join()}`).toBe(`${name}: `);
    }
  });

  it("names every failure in the label", () => {
    for (const { points } of layouts()) {
      for (const p of points) expect(p.text.includes("✕")).toBe(p.passed < p.runs);
    }
  });

  it("gives a tap on a point's centre to that point", () => {
    for (const { points } of layouts()) {
      for (const p of points) expect(pointAt(points, p.x, p.y)?.id).toBe(p.id);
    }
    expect(pointAt(layout("resume", 360).points, 0, 0)).toBeUndefined();
  });
});

describe("tooltip under a pointer", () => {
  it("keeps the focused point's tooltip over empty plot area", () => {
    expect(tooltipAfterPointer(undefined, "qwen-engram", "qwen-engram")).toBe("qwen-engram");
  });

  it("shows the point under the pointer, and stays closed once dismissed", () => {
    expect(tooltipAfterPointer("qwen-scratch", "qwen-engram", null)).toBe("qwen-scratch");
    expect(tooltipAfterPointer(undefined, "qwen-engram", null)).toBeNull();
    expect(tooltipAfterPointer(undefined, undefined, "qwen-scratch")).toBeNull();
  });
});

describe("shaded area name", () => {
  it("never covers a point", () => {
    for (const { name, points, caption } of layouts()) {
      const covered = points.filter((p) =>
        overlaps(caption, { x: p.x - 8, y: p.y - 8, width: 16, height: 16 }),
      );
      expect(`${name}: ${covered.map((p) => p.id).join()}`).toBe(`${name}: `);
    }
  });
});
