/**
 * Unit tests for continuous scroll choreography and static GPU shape buffers
 * (verifying zero camera jumps across act boundaries and dense stage-matched geometry).
 */

import { describe, expect, it } from "bun:test";
import {
  ALL_SHAPE_KEYS,
  buildAllShapeBuffers,
  EVO3_TILT_X,
  PARTICLE_COUNT,
} from "./cortex-shapes.ts";
import {
  evaluateScrollChoreography,
  type PageScrollBounds,
  stageIndexToScrollY,
} from "./scroll-choreography.ts";

const SAMPLE_BOUNDS: PageScrollBounds = {
  viewportHeight: 900,
  hero: { top: 0, height: 900 },
  evolution: { top: 900, height: 2340 }, // 260vh
  inside: { top: 3240, height: 950 },
  cooling: { top: 4190, height: 1050 },
  wire: { top: 5240, height: 1100 },
};

describe("continuous scroll choreography", () => {
  it("keeps camera Z and Y continuous across every act boundary with zero snaps", () => {
    let prev = evaluateScrollChoreography(0, SAMPLE_BOUNDS, true, 14, null);
    for (let y = 10; y <= 6300; y += 10) {
      const next = evaluateScrollChoreography(y, SAMPLE_BOUNDS, true, 14, null);
      expect(Math.abs(next.cameraZ - prev.cameraZ)).toBeLessThan(8);
      expect(Math.abs(next.cameraY - prev.cameraY)).toBeLessThan(2);
      prev = next;
    }
  });

  it("maps clickable stage pills 00..04 directly onto their exact evolution stage", () => {
    for (let idx = 0; idx <= 4; idx += 1) {
      const y = stageIndexToScrollY(idx, SAMPLE_BOUNDS, true);
      const state = evaluateScrollChoreography(y, SAMPLE_BOUNDS, true, 0, null);
      expect(state.evolutionStageIndex).toBe(idx);
      expect(Math.abs(state.evolutionPhase - idx)).toBeLessThan(0.01);
    }
  });
});

describe("precomputed static GPU shape buffers", () => {
  it("generates finite coordinates and non-empty filaments for all 12 shapes", () => {
    const shapes = buildAllShapeBuffers();
    for (const key of ALL_SHAPE_KEYS) {
      const shape = shapes[key];
      expect(shape.positions.length).toBe(PARTICLE_COUNT * 3);
      expect(shape.params.length).toBe(PARTICLE_COUNT * 4);
      expect(shape.lineVertexCount).toBeGreaterThan(0);
      for (let i = 0; i < 60; i += 1) {
        expect(Number.isFinite(shape.positions[i] ?? Number.NaN)).toBe(true);
      }
    }
  });

  it("populates evo3 concentric gix rings densely directly on the 5 target radii", () => {
    const evo3 = buildAllShapeBuffers().evo3;
    const expectedRadii = [28, 52, 76, 100, 124];
    const cosT = Math.cos(-EVO3_TILT_X);
    const sinT = Math.sin(-EVO3_TILT_X);
    let onRing = 0;

    for (let i = 0; i < PARTICLE_COUNT; i += 1) {
      const x = evo3.positions[i * 3] ?? 0;
      const y = evo3.positions[i * 3 + 1] ?? 0;
      const z = evo3.positions[i * 3 + 2] ?? 0;
      // Undo Rx(EVO3_TILT_X) to measure distance to exact ring circle in XZ
      const uz = y * sinT + z * cosT;
      const r = Math.hypot(x, uz);
      if (expectedRadii.some((target) => Math.abs(r - target) <= 4.0)) {
        onRing += 1;
      }
    }

    expect(onRing / PARTICLE_COUNT).toBeGreaterThan(0.9);
    expect(evo3.scanEnabled).toBe(true);
  });

  it("keeps evo0 broken stubs short and disconnected rather than giant empty orbital rings", () => {
    const evo0 = buildAllShapeBuffers().evo0;
    expect(evo0.emberDrift).toBe(true);
    // 22 short stub segments = 44 vertices (well below a 3-ring wireframe's 288 vertices)
    expect(evo0.lineVertexCount).toBeLessThan(80);
  });
});
