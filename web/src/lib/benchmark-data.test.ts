/**
 * Unit tests for empirical benchmark data invariants, Pareto dominance solver,
 * percentage reduction calculations, and production velocity monotonicity.
 */

import { describe, expect, it } from "bun:test";
import {
  buildParetoStepPath,
  computeParetoFrontier,
  filterPointsInDomain,
  mapLinear,
  mapLog10,
  PARETO_EXPERIMENT_POINTS,
  PARETO_GUARANTEES_POINTS,
  PARETO_VIEWS,
  percentReduction,
  percentShare,
} from "./benchmark-data.ts";
import { MERKLE_SCALING_POINTS, PRODUCTION_VELOCITY_POINTS } from "./benchmark-datasets.ts";
import {
  EXPERIMENT_CALLOUTS,
  FULL_CALLOUTS,
  PARETO_PILL_H,
  ZOOM_CALLOUTS,
} from "./chart-layout.ts";

describe("Pareto frontier solver", () => {
  it("identifies Engram v1.2 on the guarantees frontier while dominating No Memory and Raw Plans", () => {
    const frontier = computeParetoFrontier(PARETO_GUARANTEES_POINTS);
    const frontierIds = frontier.map((point) => point.id);

    expect(frontierIds).toContain("v12-lean");
    expect(frontierIds).not.toContain("no-memory");
    expect(frontierIds).not.toContain("raw-plans");
    expect(frontierIds).not.toContain("beads");
    expect(frontierIds).not.toContain("prose-handoff");
  });

  it("identifies Arm A and Arm C (Engram) on the paired A/B/C frontier while dominating Arm B", () => {
    const frontier = computeParetoFrontier(PARETO_EXPERIMENT_POINTS);
    const frontierIds = frontier.map((point) => point.id);

    expect(frontierIds).toEqual(["arm-a", "arm-c"]);
    expect(frontierIds).not.toContain("arm-b");
  });
});

describe("verified percentage reductions and ratios", () => {
  it("matches exact measured plan compression, warm/cold index drops, backlog closure, and lease split", () => {
    const planCompression = percentReduction(180432, 513);
    const warmV11Drop = percentReduction(19.1, 0.22);
    const warmV12Drop = percentReduction(19.1, 0.27);
    const coldIndexDrop = percentReduction(70.2, 6.45);
    const backlogClosure = percentShare(43, 179);
    const cleanLeasePct = percentShare(37, 50);
    const ttlLeasePct = percentShare(13, 50);

    expect(planCompression).toBeCloseTo(99.7, 1);
    expect(warmV11Drop).toBeCloseTo(98.8, 1);
    expect(warmV12Drop).toBeCloseTo(98.6, 1);
    expect(coldIndexDrop).toBeCloseTo(90.8, 1);
    expect(backlogClosure).toBeCloseTo(24.0, 1);
    expect(cleanLeasePct).toBe(74);
    expect(ttlLeasePct).toBe(26);
    expect(cleanLeasePct + ttlLeasePct).toBe(100);
  });
});

describe("production velocity and SVG scale helpers", () => {
  it("keeps the 14-hour sprint velocity curve monotonically non-decreasing from 0 to 43", () => {
    expect(PRODUCTION_VELOCITY_POINTS[0]?.done).toBe(0);
    expect(PRODUCTION_VELOCITY_POINTS.at(-1)?.done).toBe(43);

    for (let i = 0; i < PRODUCTION_VELOCITY_POINTS.length; i += 1) {
      const point = PRODUCTION_VELOCITY_POINTS[i];
      expect(point).toBeDefined();
      if (!point) continue;

      expect(Number.isFinite(point.hours)).toBe(true);
      expect(Number.isFinite(point.done)).toBe(true);
      expect(Number.isFinite(point.seq)).toBe(true);

      if (i > 0) {
        const prev = PRODUCTION_VELOCITY_POINTS[i - 1];
        if (!prev) continue;
        expect(point.done).toBeGreaterThanOrEqual(prev.done);
        expect(point.hours).toBeGreaterThan(prev.hours);
        expect(point.seq).toBeGreaterThan(prev.seq);
      }
    }
  });

  it("maps log10, linear, and step-path coordinates into finite SVG plot bounds", () => {
    const xLow = mapLog10(414, 300, 300000, 74, 720);
    const xHigh = mapLog10(230617, 300, 300000, 74, 720);
    const yTop = mapLinear(100, 0, 100, 296, 42);
    const yBottom = mapLinear(0, 0, 100, 296, 42);

    expect(Number.isFinite(xLow) && xLow >= 74 && xLow < xHigh && xHigh <= 720).toBe(true);
    expect(yTop).toBe(42);
    expect(yBottom).toBe(296);

    const stepPath = buildParetoStepPath([
      { x: 180, y: 126 },
      { x: 270, y: 98 },
    ]);
    expect(stepPath).toBe("M 180.0 126.0 L 270.0 126.0 L 270.0 98.0");
    expect(MERKLE_SCALING_POINTS.length).toBe(3);
  });

  it("isolates the 5 frontier cluster points inside the 350–2,500 token zoom domain", () => {
    const zoom = PARETO_VIEWS.guarantees.zoomFrontier;
    expect(zoom).toBeDefined();
    if (!zoom) return;

    const zoomed = filterPointsInDomain(PARETO_GUARANTEES_POINTS, zoom.domainX);
    expect(zoomed.map((p) => p.id)).toEqual(["v12-lean", "v12-rich", "v11", "v10", "beads"]);
  });

  it("keeps all Pareto callout pills pairwise disjoint across Full, Zoom Frontier, and A/B/C", () => {
    for (const map of [FULL_CALLOUTS, ZOOM_CALLOUTS, EXPERIMENT_CALLOUTS]) {
      const specs = Object.values(map);
      for (let i = 0; i < specs.length; i += 1) {
        const a = specs[i];
        if (!a) continue;
        for (let j = i + 1; j < specs.length; j += 1) {
          const b = specs[j];
          if (!b) continue;
          const overlapX = Math.abs(a.pillX - b.pillX) < (a.pillW + b.pillW) / 2;
          const overlapY = Math.abs(a.pillY - b.pillY) < PARETO_PILL_H;
          expect(overlapX && overlapY).toBe(false);
        }
      }
    }
  });
});
