/** Several small figures in one formation: the snapshot corridor and the row of releases. */

import { PLANNED, RELEASES } from "../../lib/content.ts";
import { type Figure, figureFromSeed, type Layer } from "../../lib/guilloche.ts";
import {
  columnOffsets,
  type Disc,
  discGrid,
  discRadius,
  type ReleaseColumn,
  releaseColumns,
} from "../../lib/release-columns.ts";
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

/** The row this page shows. */
export const RELEASE_ROW = releaseColumns(RELEASES, PLANNED);

/** Outer edge of the first release's core, and the width of a band while a major has up to six. */
const CORE_EDGE = 0.28;
const BAND_WIDTH = 0.135;
/** Colour along the heat ramp, hottest at the centre; longer majors interpolate between these. */
const BAND_HEAT = [1, 0.84, 0.66, 0.5, 0.3, 0.14] as const;
/** Bands that fit at full width; more of them share the same outer edge, each one thinner. */
const FULL_BANDS = BAND_HEAT.length;
/** A band's strands reach this far either side of its radius, as a share of the band width. */
const BAND_SPREAD = 0.42;
/** The last of `n` bands ends `n - EDGE_INSET` band widths past the core. */
const EDGE_INSET = 1.5 - BAND_SPREAD;
/** Seed suffix and `figureFromSeed` layer of the first bands: core, rose, two weaves, two laces. */
const PATTERNS = [
  ["", 0],
  ["", 2],
  ["", 5],
  [":outer", 5],
  ["", 7],
  [":outer", 7],
] as const;

/** The pattern of band `i`. Past the first six, weave and lace alternate from fresh seeds. */
function bandPattern(i: number): Layer {
  const [suffix, kind] = PATTERNS[i] ?? [`:${i}`, i % 2 === 0 ? 5 : 7];
  const layer = figureFromSeed(`engram-releases${suffix}`).layers[kind];
  if (!layer) throw new Error(`release band ${i}: the seeded figure has no layer ${kind}`);
  return layer;
}

function bandHeat(i: number, of: number): number {
  const at = (i * (FULL_BANDS - 1)) / (Math.max(of, FULL_BANDS) - 1);
  const low = Math.floor(at);
  const from = BAND_HEAT[low] ?? 0;
  return from + ((BAND_HEAT[low + 1] ?? from) - from) * (at - low);
}

/**
 * Fits a pattern into band `i` of a major that holds `of`, so bands never cross and none passes
 * the outer edge. Flat, so perspective cannot pull the bands off their rim at the row's ends.
 */
function band(i: number, of: number): Layer {
  const pattern = bandPattern(i);
  // A longer major narrows its bands so that its last one ends where the sixth one does.
  const width =
    of <= FULL_BANDS ? BAND_WIDTH : (BAND_WIDTH * (FULL_BANDS - EDGE_INSET)) / (of - EDGE_INSET);
  const reach = pattern.amplitude + pattern.harmonicAmplitude;
  // The core scales as a whole; an outer band keeps a margin on both sides of its own radius.
  const scale = i === 0 ? CORE_EDGE / (pattern.radius + reach) : (width * BAND_SPREAD) / reach;
  const radius = i === 0 ? pattern.radius * scale : CORE_EDGE + (i - 0.5) * width;
  return {
    ...pattern,
    radius,
    amplitude: pattern.amplitude * scale,
    harmonicAmplitude: pattern.harmonicAmplitude * scale,
    heat: bandHeat(i, of),
    lift: 0,
    depth: 0,
  };
}

/** The figure a release leaves: the one before it in its major plus one more band. */
export function releaseFigure({ bands, of }: Pick<Disc, "bands" | "of">): Figure {
  return { layers: Array.from({ length: bands }, (_, i) => band(i, of)) };
}

export type PlacedDisc = {
  readonly column: number;
  /** Which of the column's `parts` discs this is; only the older column holds more than one. */
  readonly part: number;
  readonly parts: number;
  readonly bands: number;
  readonly figure: Figure;
  readonly center: Vec3;
  readonly radius: number;
  /** Radius relative to a full-size disc. */
  readonly scale: number;
};

const FULL_SLOT = { x: 0, y: 0, scale: 1 };

/** Every engraved disc of the row where the stage draws it: particles and lines share this. */
export function releaseDiscs(aspect: number, row = RELEASE_ROW): readonly PlacedDisc[] {
  const offsets = columnOffsets(row.length, aspect);
  const full = discRadius(aspect);
  return row.flatMap((entry: ReleaseColumn, column) => {
    if (entry.kind === "planned") return [];
    const discs = entry.kind === "older" ? entry.discs : [entry.disc];
    const { slots } = discGrid(discs.length);
    return discs.map((disc, part): PlacedDisc => {
      const slot = (entry.kind === "older" ? slots[part] : undefined) ?? FULL_SLOT;
      return {
        column,
        part,
        parts: discs.length,
        bands: disc.bands,
        figure: releaseFigure(disc),
        center: [(offsets[column] ?? 0) + slot.x * full, slot.y * full, 0],
        radius: full * slot.scale,
        scale: slot.scale,
      };
    });
  });
}

/** The empty dashed ring: the next release, not engraved yet. */
function plannedRing(formation: Formation, start: number, center: Vec3, radius: number): void {
  const [x, y, z] = center;
  for (let j = 0; j < 640; j += 1) {
    const theta = (j / 640) * Math.PI * 2;
    if (Math.floor(j / 16) % 2 === 1) continue;
    place(formation, start + j, {
      x: x + Math.cos(theta) * radius,
      y: y + Math.sin(theta) * radius,
      z,
      ink: INK.ink,
      alpha: 0.75,
      size: 2.4,
    });
  }
}

export function releaseFormation(count: number, aspect: number, row = RELEASE_ROW): Formation {
  const formation = createFormation(count);
  const share = Math.floor(count / row.length);
  for (const disc of releaseDiscs(aspect, row)) {
    const room = Math.floor(share / disc.parts);
    // A disc gets more ink with each band, and less when it is drawn small.
    const ink = Math.min(1, 0.45 + (disc.bands - 1) * 0.11) * disc.scale;
    fillFigure(formation, disc.figure, {
      start: disc.column * share + disc.part * room,
      count: Math.min(room, Math.floor(share * ink)),
      radius: disc.radius,
      center: disc.center,
      scale: 1.9 * Math.max(0.6, disc.scale),
      alpha: 0.8,
      flat: true,
    });
  }
  const last = row.length - 1;
  if (row[last]?.kind === "planned") {
    const x = columnOffsets(row.length, aspect)[last] ?? 0;
    plannedRing(formation, last * share, [x, 0, 0], discRadius(aspect) * 0.97);
  }
  return formation;
}
