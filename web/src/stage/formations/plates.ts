/** Several small figures in one formation: the snapshot corridor and the row of releases. */

import { type Figure, figureFromSeed, type Layer } from "../../lib/guilloche.ts";
import { createFormation, type Formation, INK, place } from "../formation.ts";
import { fillFigure } from "./figure.ts";

export type Vec3 = readonly [number, number, number];

/** Snapshots A, B, C and R, receding in depth. R carries A's figure: rollback restores it. */
export const LEDGER_PLATES: readonly Vec3[] = [
  [0, 0, 0],
  [0, 0, -5],
  [0, 0, -10],
  [0, 0, -15],
];

export function ledgerFormation(count: number, headSeed: string): Formation {
  const formation = createFormation(count);
  const share = Math.floor(count / LEDGER_PLATES.length);
  const seeds = [`${headSeed}:A`, `${headSeed}:B`, `${headSeed}:C`, `${headSeed}:A`];
  LEDGER_PLATES.forEach((center, i) => {
    fillFigure(formation, figureFromSeed(seeds[i] ?? headSeed), {
      start: i * share,
      count: share,
      radius: 1.75,
      center,
    });
  });
  return formation;
}

/** Seven places in a row, matching seven 13.8 vw columns of text below them. */
export function releaseCenters(aspect: number): readonly Vec3[] {
  const spacing = 0.138 * 2 * 12.4 * Math.tan((20 * Math.PI) / 180) * aspect;
  return Array.from({ length: 7 }, (_, i): Vec3 => [(i - 3) * spacing, 0, 0]);
}

/** Outer edge of the first release's core, and the width of every band engraved after it. */
const CORE_EDGE = 0.28;
const BAND_WIDTH = 0.135;
/** One colour step along the heat ramp per band, hottest at the centre. */
const BAND_HEAT = [1, 0.84, 0.66, 0.5, 0.3, 0.14] as const;

/** The patterned layers of two seeded figures, innermost first: one for each release. */
function bandPatterns(): readonly Layer[] {
  const first = figureFromSeed("engram-releases").layers;
  const second = figureFromSeed("engram-releases:outer").layers;
  // In `figureFromSeed` order, 0 is the core, 2 the rose, 5 the weave and 7 the lace.
  return [first[0], first[2], first[5], second[5], first[7], second[7]].filter(
    (layer) => layer !== undefined,
  );
}

/**
 * Fits a pattern into band `i`, so bands never cross and each release reaches one step further.
 * Flat, so perspective cannot pull the bands off their rim at the ends of the row.
 */
function band(pattern: Layer, i: number): Layer {
  const reach = pattern.amplitude + pattern.harmonicAmplitude;
  // The core scales as a whole; an outer band keeps a margin on both sides of its own radius.
  const scale = i === 0 ? CORE_EDGE / (pattern.radius + reach) : (BAND_WIDTH * 0.42) / reach;
  const radius = i === 0 ? pattern.radius * scale : CORE_EDGE + (i - 0.5) * BAND_WIDTH;
  return {
    ...pattern,
    radius,
    amplitude: pattern.amplitude * scale,
    harmonicAmplitude: pattern.harmonicAmplitude * scale,
    heat: BAND_HEAT[i] ?? 0,
    lift: 0,
    depth: 0,
  };
}

/** The figure each release draws: the one before it plus one more band. */
export function releaseFigures(): readonly Figure[] {
  const bands = bandPatterns().map(band);
  return bands.map((_, i) => ({ layers: bands.slice(0, i + 1) }));
}

export function releaseRadius(centers: readonly Vec3[]): number {
  return ((centers[1]?.[0] ?? 0) - (centers[0]?.[0] ?? 0)) * 0.43;
}

export function releaseFormation(count: number, aspect: number): Formation {
  const formation = createFormation(count);
  const centers = releaseCenters(aspect);
  const radius = releaseRadius(centers);
  const share = Math.floor(count / centers.length);
  releaseFigures().forEach((figure, i) => {
    const used = Math.floor(share * (0.45 + i * 0.11));
    fillFigure(formation, figure, {
      start: i * share,
      count: used,
      radius,
      center: centers[i] ?? [0, 0, 0],
      scale: 1.9,
      alpha: 0.8,
      flat: true,
    });
  });
  // The empty ring: the next release, not engraved yet.
  const [gx, gy, gz] = centers[6] ?? [0, 0, 0];
  for (let j = 0; j < 640; j += 1) {
    const theta = (j / 640) * Math.PI * 2;
    if (Math.floor(j / 16) % 2 === 1) continue;
    place(formation, 6 * share + j, {
      x: gx + Math.cos(theta) * radius * 0.97,
      y: gy + Math.sin(theta) * radius * 0.97,
      z: gz,
      ink: INK.ink,
      alpha: 0.75,
      size: 2.4,
    });
  }
  return formation;
}
