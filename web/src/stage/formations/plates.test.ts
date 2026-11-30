/** Each release must visibly add one band: nothing redrawn, nothing crossing, steady growth. */

import { describe, expect, it } from "bun:test";
import { RELEASES } from "../../lib/content.ts";
import { type Layer, layerPoint, type Point3, RIM_RADIUS } from "../../lib/guilloche.ts";
import { releaseFigures } from "./plates.ts";

/** Nearest and farthest distance from the centre that a layer's strands reach. */
function extent(layer: Layer): readonly [number, number] {
  const point: Point3 = [0, 0, 0];
  let [near, far] = [Number.POSITIVE_INFINITY, 0];
  for (let strand = 0; strand < layer.strands; strand += 1) {
    for (let k = 0; k < 720; k += 1) {
      layerPoint(layer, strand, (k / 720) * Math.PI * 2, point);
      const radius = Math.hypot(point[0], point[1]);
      [near, far] = [Math.min(near, radius), Math.max(far, radius)];
    }
  }
  return [near, far];
}

describe("releaseFigures", () => {
  const figures = releaseFigures();
  const bands = figures.at(-1)?.layers ?? [];

  it("adds exactly one band per release and keeps the earlier ones", () => {
    expect(figures).toHaveLength(RELEASES.length);
    figures.forEach((figure, i) => {
      expect(figure.layers).toEqual(bands.slice(0, i + 1));
    });
  });

  it("keeps the bands apart and inside the rim", () => {
    const extents = bands.map(extent);
    for (let i = 1; i < extents.length; i += 1) {
      expect(extents[i]?.[0]).toBeGreaterThan(extents[i - 1]?.[1] ?? 1);
    }
    expect(extents.at(-1)?.[1]).toBeLessThan(RIM_RADIUS);
  });

  it("grows by a clear, similar step each release", () => {
    const outer = bands.map((layer) => extent(layer)[1]);
    const steps = outer.slice(1).map((far, i) => far - (outer[i] ?? 0));
    expect(Math.min(...steps)).toBeGreaterThan(0.1);
    expect(Math.max(...steps) / Math.min(...steps)).toBeLessThan(1.35);
  });
});
