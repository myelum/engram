/** The figure must be deterministic: the page claims the same hash draws the same engraving. */

import { describe, expect, it } from "bun:test";
import { figureFromSeed, layerPoint, type Point3, RIM_RADIUS } from "./guilloche.ts";
import { between, seededRandom } from "./seed.ts";

describe("figureFromSeed", () => {
  it("draws the same figure for the same seed", () => {
    expect(figureFromSeed("97d5a546")).toEqual(figureFromSeed("97d5a546"));
  });

  it("draws a different figure when one character changes", () => {
    expect(figureFromSeed("97d5a546")).not.toEqual(figureFromSeed("97d5a547"));
  });

  it("keeps every strand inside the rim", () => {
    const point: Point3 = [0, 0, 0];
    for (const seed of ["a", "b", "c", "snapshot-89"]) {
      for (const layer of figureFromSeed(seed).layers) {
        for (let k = 0; k < 720; k += 1) {
          layerPoint(layer, k % layer.strands, (k / 720) * Math.PI * 2, point);
          expect(Math.hypot(point[0], point[1])).toBeLessThan(RIM_RADIUS);
        }
      }
    }
  });
});

describe("seededRandom", () => {
  it("repeats for a seed and stays in range", () => {
    const [a, b] = [seededRandom("x"), seededRandom("x")];
    for (let i = 0; i < 100; i += 1) expect(a()).toBe(b());
    for (let i = 0; i < 500; i += 1) {
      const n = between(a, 3, 5);
      expect(n >= 3 && n <= 5 && Number.isInteger(n)).toBe(true);
    }
  });
});
