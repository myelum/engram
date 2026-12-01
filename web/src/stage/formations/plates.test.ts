/** Each release must visibly add one band: nothing redrawn, nothing crossing, inside the rim. */

import { describe, expect, it } from "bun:test";
import { type Layer, layerPoint, type Point3, RIM_RADIUS } from "../../lib/guilloche.ts";
import { releaseColumns } from "../../lib/release-columns.ts";
import { type Formation, INK } from "../formation.ts";
import { releaseFigure, releaseFormation } from "./plates.ts";

/** Outer edge of the sixth band as first drawn; no disc may reach further. */
const OUTER_EDGE = 0.955;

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

const major = (of: number) => releaseFigure({ bands: of, of }).layers;

describe.each([1, 6, 7, 11, 12, 24])("a major with %i releases", (of) => {
  const bands = major(of);

  it("adds exactly one band per release and keeps the earlier ones", () => {
    expect(bands).toHaveLength(of);
    for (let n = 1; n <= of; n += 1) {
      expect(releaseFigure({ bands: n, of }).layers).toEqual(bands.slice(0, n));
    }
  });

  it("keeps the bands apart and inside the outer edge", () => {
    const extents = bands.map(extent);
    for (let i = 1; i < extents.length; i += 1) {
      expect(extents[i]?.[0]).toBeGreaterThan(extents[i - 1]?.[1] ?? 1);
    }
    expect(extents.at(-1)?.[1]).toBeLessThan(Math.min(OUTER_EDGE, RIM_RADIUS));
  });

  it("cools steadily from the centre out", () => {
    const heat = bands.map((layer) => layer.heat);
    expect(heat[0]).toBe(1);
    for (let i = 1; i < heat.length; i += 1) expect(heat[i]).toBeLessThan(heat[i - 1] ?? 0);
    if (of >= 6) expect(heat.at(-1)).toBeCloseTo(0.14, 10);
  });
});

/** Farthest a band's strands can get from the centre, whatever their phase. */
const reach = (layer: Layer | undefined): number =>
  layer ? layer.radius + layer.amplitude + layer.harmonicAmplitude : Number.NaN;

describe("band growth", () => {
  it.each([7, 13])("keeps %i bands within the reach of six", (of) => {
    expect(reach(major(of).at(-1))).toBeLessThanOrEqual(reach(major(6).at(-1)) + 1e-12);
  });

  it("keeps today's bands and colours for up to six releases", () => {
    expect(major(6).map((layer) => layer.heat)).toEqual([1, 0.84, 0.66, 0.5, 0.3, 0.14]);
    expect(releaseFigure({ bands: 2, of: 2 }).layers).toEqual(major(6).slice(0, 2));
  });

  it("grows by a clear, similar step each release", () => {
    const outer = major(6).map((layer) => extent(layer)[1]);
    const steps = outer.slice(1).map((far, i) => far - (outer[i] ?? 0));
    expect(Math.min(...steps)).toBeGreaterThan(0.1);
    expect(Math.max(...steps) / Math.min(...steps)).toBeLessThan(1.35);
  });
});

/** Particles drawn in plain ink: only the planned release's dashed ring uses it. */
const ringDots = ({ tint, count }: Formation): number =>
  Array.from({ length: count }, (_, i) => i).filter(
    (i) => tint[i * 3 + 1] === INK.ink && (tint[i * 3 + 2] ?? 0) > 0,
  ).length;

describe("planned ring", () => {
  const releases = ["1.0", "1.1"].map((version) => ({ version, title: version, detail: "" }));
  const dots = (row: ReturnType<typeof releaseColumns>) =>
    ringDots(releaseFormation(8000, 1.6, row));

  it("is drawn for an announced release and left out otherwise", () => {
    expect(dots(releaseColumns(releases, { version: "1.2", items: [] }))).toBeGreaterThan(0);
    expect(dots(releaseColumns(releases, undefined))).toBe(0);
  });
});
