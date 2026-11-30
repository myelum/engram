/** Spreads particles along the strands of a rose-engine figure. */

import {
  type Figure,
  figureFromSeed,
  inkWeight,
  layerPoint,
  type Point3,
  RIM_RADIUS,
  RIM_TICKS,
} from "../../lib/guilloche.ts";
import { createFormation, type Formation, place } from "../formation.ts";

const GOLDEN = 0.6180339887498949;
const TAU = Math.PI * 2;

export type FigurePlacement = {
  readonly start: number;
  readonly count: number;
  readonly radius: number;
  readonly center: readonly [number, number, number];
  readonly alpha?: number;
  /** Point size multiplier for figures seen from far away. */
  readonly scale?: number;
  /** Keeps the rim in the figure's own plane, for figures seen off-axis. */
  readonly flat?: boolean;
};

/** Writes `figure` into `formation[start, start + count)`. */
export function fillFigure(formation: Formation, figure: Figure, at: FigurePlacement): void {
  const ticks = Math.min(RIM_TICKS, Math.floor(at.count * 0.02));
  const total = figure.layers.reduce((sum, layer) => sum + inkWeight(layer), 0);
  const point: Point3 = [0, 0, 0];
  const [cx, cy, cz] = at.center;
  const alpha = at.alpha ?? 1;
  const scale = at.scale ?? 1;
  let index = at.start;
  const end = at.start + at.count - ticks;
  figure.layers.forEach((layer, layerIndex) => {
    const isLast = layerIndex === figure.layers.length - 1;
    const share = Math.floor(((at.count - ticks) * inkWeight(layer)) / total);
    const take = isLast ? end - index : Math.min(share, end - index);
    for (let j = 0; j < take; j += 1) {
      const strand = j % layer.strands;
      const theta = ((Math.floor(j / layer.strands) * GOLDEN + strand * 0.113) % 1) * TAU;
      layerPoint(layer, strand, theta, point);
      place(formation, index, {
        x: cx + point[0] * at.radius,
        y: cy + point[1] * at.radius,
        z: cz + point[2] * at.radius,
        spin: layer.spin,
        pivot: [cx, cy],
        heat: layer.heat,
        alpha: alpha * (layer.amplitude === 0 ? 0.5 : 0.82),
        size: (layer.heat > 0.9 ? 1.7 : 1.45) * scale,
      });
      index += 1;
    }
  });
  for (let t = 0; t < ticks; t += 1) {
    const theta = (t / ticks) * TAU;
    place(formation, at.start + at.count - ticks + t, {
      x: cx + Math.cos(theta) * RIM_RADIUS * at.radius,
      y: cy + Math.sin(theta) * RIM_RADIUS * at.radius,
      z: at.flat ? cz : cz - 0.07 * at.radius,
      spin: 0.004,
      pivot: [cx, cy],
      heat: 0.08,
      alpha: alpha * 0.9,
      size: 2.1 * scale,
    });
  }
}

export function figureFormation(count: number, seed: string, radius: number): Formation {
  const formation = createFormation(count);
  fillFigure(formation, figureFromSeed(seed), {
    start: 0,
    count,
    radius,
    center: [0, 0, 0],
  });
  return formation;
}
