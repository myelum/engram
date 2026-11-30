/** The trade-off plot is drawn at its true size, from phone to desktop. */

import { describe, expect, it } from "bun:test";
import { type PlotView, plotFrame, plotLayout } from "./plot-model.ts";

const VIEWS: readonly PlotView[] = ["qwen4", "deepseek", "neon", "path", "v1.0-static"];

describe("plot model", () => {
  it("clamps the drawing box", () => {
    expect(plotFrame(120).width).toBe(280);
    expect(plotFrame(2000).width).toBe(920);
    expect(plotFrame(320).height).toBeLessThan(plotFrame(900).height);
  });

  it("places every point inside the axes", () => {
    for (const width of [320, 900]) {
      const frame = plotFrame(width);
      for (const view of VIEWS) {
        for (const point of plotLayout(view, frame).points) {
          expect(point.x).toBeGreaterThanOrEqual(frame.left);
          expect(point.x).toBeLessThanOrEqual(frame.width - frame.right);
          expect(point.y).toBeGreaterThanOrEqual(frame.top);
          expect(point.y).toBeLessThanOrEqual(frame.height - frame.bottom);
        }
      }
    }
  });

  it("moves crowded labels only on phones", () => {
    const label = (width: number) =>
      plotLayout("qwen4", plotFrame(width)).points.find((p) => p.arm === "handoff")?.labelPos;
    expect(label(320)).toBe("tl");
    expect(label(900)).toBe("bl");
  });
});
