/**
 * Rose-engine figures: the engraved rosettes of security printing, derived deterministically
 * from a seed (a ledger hash). Same seed, same figure; any other seed, another figure.
 */

import { between, type Random, seededRandom } from "./seed.ts";

export type Layer = {
  readonly radius: number;
  readonly amplitude: number;
  readonly lobes: number;
  readonly harmonic: number;
  readonly harmonicAmplitude: number;
  readonly envelope: number;
  readonly strands: number;
  readonly phase: number;
  readonly lift: number;
  readonly depth: number;
  /** Rotation in radians per second. */
  readonly spin: number;
  /** Colour position on the heat ramp, `1` is hottest. */
  readonly heat: number;
};

export type Figure = {
  readonly layers: readonly Layer[];
};

export type Point3 = [number, number, number];

/** Dots around the rim: one per step of Engram's 256-step half-life table. */
export const RIM_TICKS = 256;
export const RIM_RADIUS = 1.012;

const TAU = Math.PI * 2;

function core(random: Random): Layer {
  return {
    radius: 0.1,
    amplitude: 0.045 + random() * 0.035,
    lobes: between(random, 4, 13),
    harmonic: between(random, 2, 6),
    harmonicAmplitude: 0.006 + random() * 0.018,
    envelope: 0,
    strands: between(random, 8, 18),
    phase: random() * TAU,
    lift: 0.13,
    depth: 0.025,
    spin: 0.07,
    heat: 1,
  };
}

function rose(random: Random): Layer {
  const lobes = between(random, 3, 17);
  return {
    radius: 0.31,
    amplitude: 0.07 + random() * 0.06,
    lobes,
    harmonic: random() < 0.5 ? lobes * 2 : between(random, 2, 9),
    harmonicAmplitude: 0.01 + random() * 0.036,
    envelope: random() < 0.35 ? between(random, 2, 6) : 0,
    strands: between(random, 14, 28),
    phase: random() * TAU,
    lift: 0.07,
    depth: 0.055,
    spin: -0.028,
    heat: 0.84,
  };
}

function weave(random: Random): Layer {
  return {
    radius: 0.555,
    amplitude: 0.032 + random() * 0.042,
    lobes: between(random, 9, 44),
    harmonic: between(random, 3, 11),
    harmonicAmplitude: 0.004 + random() * 0.018,
    envelope: random() < 0.5 ? between(random, 3, 9) : 0,
    strands: between(random, 7, 16),
    phase: random() * TAU,
    lift: 0.01,
    depth: 0.025,
    spin: 0.019,
    heat: 0.58,
  };
}

function lace(random: Random): Layer {
  return {
    radius: 0.8,
    amplitude: 0.075 + random() * 0.038,
    lobes: between(random, 26, 84),
    harmonic: between(random, 4, 18),
    harmonicAmplitude: 0.012 + random() * 0.03,
    envelope: between(random, 3, 16),
    strands: between(random, 6, 12),
    phase: random() * TAU,
    lift: -0.05,
    depth: 0.045,
    spin: -0.012,
    heat: 0.3,
  };
}

function ring(radius: number, heat: number, spin: number, lift: number): Layer {
  return {
    radius,
    amplitude: 0,
    lobes: 1,
    harmonic: 1,
    harmonicAmplitude: 0,
    envelope: 0,
    strands: 1,
    phase: 0,
    lift,
    depth: 0,
    spin,
    heat,
  };
}

/** Builds the layered figure for a seed such as a snapshot hash. */
export function figureFromSeed(seed: string): Figure {
  const random = seededRandom(seed);
  return {
    layers: [
      core(random),
      ring(0.188, 0.95, 0, 0.1),
      rose(random),
      ring(0.462, 0.7, 0, 0.04),
      ring(0.476, 0.7, 0, 0.04),
      weave(random),
      ring(0.642, 0.46, 0, -0.01),
      lace(random),
      ring(0.945, 0.14, 0, -0.07),
      ring(0.962, 0.1, 0, -0.07),
    ],
  };
}

/** Point on one strand of a layer at angle `theta`, written into `out`. */
export function layerPoint(layer: Layer, strand: number, theta: number, out: Point3): Point3 {
  const shift = layer.phase + (TAU * strand) / layer.strands;
  const swell = layer.envelope ? 0.62 + 0.38 * Math.sin(layer.envelope * theta + layer.phase) : 1;
  const radius =
    layer.radius +
    layer.amplitude * swell * Math.sin(layer.lobes * theta + shift) +
    layer.harmonicAmplitude * Math.sin(layer.harmonic * theta - shift);
  out[0] = radius * Math.cos(theta);
  out[1] = radius * Math.sin(theta);
  out[2] = layer.lift + layer.depth * Math.sin(layer.harmonic * theta + shift);
  return out;
}

/** Number of straight segments that keep a strand smooth. */
export function segmentsFor(layer: Layer): number {
  return layer.amplitude === 0 ? 240 : Math.max(360, layer.lobes * 22);
}

/** Relative share of ink a layer needs, used to spread particles evenly over the figure. */
export function inkWeight(layer: Layer): number {
  const length = TAU * layer.radius * layer.strands;
  const waviness = 1 + (layer.amplitude * layer.lobes) / (layer.radius + 0.01);
  return length * Math.sqrt(waviness);
}
