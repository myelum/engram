/** The rose-engine figure of a hash (same bytes, same figure) and how to stroke it. */

import { cssVar, fit, TAU } from "../dom.ts";

type Layer = {
  readonly r: number;
  readonly a: number;
  readonly l: number;
  readonly h: number;
  readonly ha: number;
  readonly e: number;
  readonly s: number;
  readonly p: number;
};

/** Sampled radii per layer: layer → strand → points. */
export type Figure = readonly (readonly Float32Array[])[];

const SEGMENTS = [360, 480, 720, 1200] as const;

const turn = (n: number, fn: (angle: number) => number): Float32Array =>
  Float32Array.from({ length: n }, (_, i) => fn((TAU * i) / n));
const COS = SEGMENTS.map((n) => turn(n, Math.cos));
const SIN = SEGMENTS.map((n) => turn(n, Math.sin));

function seeded(text: string): () => number {
  let h = 1779033703 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  const next = () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return h >>> 0;
  };
  let [a, b, c, d] = [next(), next(), next(), next()];
  return () => {
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
}

function layers(hash: string): readonly Layer[] {
  const rnd = seeded(hash);
  const int = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
  // Field order matters: each rnd() call must happen in this sequence.
  const core = {
    r: 0.1,
    a: 0.045 + rnd() * 0.035,
    l: int(4, 13),
    h: int(2, 6),
    ha: 0.006 + rnd() * 0.018,
    e: 0,
    s: int(8, 18),
    p: rnd() * TAU,
  };
  const lobes = int(3, 17);
  const rose = {
    r: 0.31,
    a: 0.07 + rnd() * 0.06,
    l: lobes,
    h: rnd() < 0.5 ? lobes * 2 : int(2, 9),
    ha: 0.01 + rnd() * 0.036,
    e: rnd() < 0.35 ? int(2, 6) : 0,
    s: int(14, 28),
    p: rnd() * TAU,
  };
  const weave = {
    r: 0.555,
    a: 0.032 + rnd() * 0.042,
    l: int(9, 44),
    h: int(3, 11),
    ha: 0.004 + rnd() * 0.018,
    e: rnd() < 0.5 ? int(3, 9) : 0,
    s: int(7, 16),
    p: rnd() * TAU,
  };
  const lace = {
    r: 0.8,
    a: 0.075 + rnd() * 0.038,
    l: int(26, 84),
    h: int(4, 18),
    ha: 0.012 + rnd() * 0.03,
    e: int(3, 16),
    s: int(6, 12),
    p: rnd() * TAU,
  };
  return [core, rose, weave, lace];
}

function sample(layer: Layer, k: number): Float32Array[] {
  return Array.from({ length: layer.s }, (_, s) => {
    const shift = layer.p + (TAU * s) / layer.s;
    return turn(SEGMENTS[k] ?? 360, (t) => {
      const swell = layer.e ? 0.62 + 0.38 * Math.sin(layer.e * t + layer.p) : 1;
      return (
        layer.r +
        layer.a * swell * Math.sin(layer.l * t + shift) +
        layer.ha * Math.sin(layer.h * t - shift)
      );
    });
  });
}

const cache = new Map<string, Figure>();

/** The figure of a hash, sampled once and cached. */
export function figureOf(hash: string): Figure {
  let figure = cache.get(hash);
  if (!figure) {
    figure = layers(hash).map(sample);
    cache.set(hash, figure);
  }
  return figure;
}

/** The colours and blend a seal is stroked with. */
export type Ink = {
  readonly heat: readonly string[];
  readonly layers: readonly string[];
  readonly warn: string;
  readonly mode: GlobalCompositeOperation;
  readonly alpha: number;
};

/** The current theme's seal colours. */
export function readInk(): Ink {
  const heat = [0, 1, 2, 3, 4, 5].map((i) => cssVar(`--heat-${i}`));
  const pick = (i: number) => heat[i] ?? "currentColor";
  return {
    heat,
    layers: [pick(5), pick(4), pick(3), pick(1)],
    warn: cssVar("--warn"),
    mode: cssVar("--seal-mode") as GlobalCompositeOperation,
    alpha: Number(cssVar("--seal-alpha")),
  };
}

/** One layer to stroke, between two figures. */
export type Stroke = {
  readonly size: number;
  readonly layer: number;
  readonly from: Figure;
  readonly to: Figure;
  readonly mix: number;
  readonly sweep: number;
  readonly strength: number;
  readonly zoom?: number;
  readonly most?: number;
};

/** Strokes one layer, morphing from one figure to another, up to `sweep` of a turn. */
export function strokeLayer(ctx: CanvasRenderingContext2D, ink: Ink, stroke: Stroke): void {
  const { size, layer, mix, sweep, strength, zoom = 1, most = Number.POSITIVE_INFINITY } = stroke;
  const n = SEGMENTS[layer] ?? 360;
  const upto = Math.round(sweep * n);
  const a = stroke.from[layer];
  const b = stroke.to[layer];
  const cos = COS[layer];
  const sin = SIN[layer];
  if (upto < 1 || !a || !b || !cos || !sin) return;
  const c = size / 2;
  const radius = c * 0.955 * zoom;
  ctx.strokeStyle = ink.layers[layer] ?? "currentColor";
  ctx.lineWidth = Math.max(0.55, size / 800);
  const count = Math.max(a.length, b.length);
  for (let s = 0; s < count; s += Math.max(1, Math.floor(count / most))) {
    const ra = a[s % a.length] as Float32Array;
    const rb = b[s % b.length] as Float32Array;
    ctx.globalAlpha = ((s < a.length ? 1 - mix : 0) + (s < b.length ? mix : 0)) * strength;
    ctx.beginPath();
    for (let i = 0; i <= upto; i++) {
      const j = i % n;
      const r = ((ra[j] as number) + ((rb[j] as number) - (ra[j] as number)) * mix) * radius;
      const x = c + r * (cos[j] as number);
      const y = c + r * (sin[j] as number);
      if (i) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    }
    ctx.stroke();
  }
}

type Ring = {
  readonly c: number;
  readonly r: number;
  readonly color: string;
  readonly alpha: number;
  readonly gap?: number;
  readonly width?: number;
};

function ring(
  ctx: CanvasRenderingContext2D,
  { c, r, color, alpha, gap = 0, width = 1 }: Ring,
): void {
  const at = TAU * 0.875;
  ctx.strokeStyle = color;
  ctx.globalAlpha = alpha;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.arc(c, c, r, at + gap / 2, at - gap / 2 + TAU);
  ctx.stroke();
}

/** The rim is whole while the bytes match and breaks open when they do not (`broken` 0..1). */
export function drawRim(
  ctx: CanvasRenderingContext2D,
  ink: Ink,
  size: number,
  broken: number,
): void {
  const c = size / 2;
  const R = c * 0.955;
  const gap = broken * TAU * 0.17;
  const outer = broken > 0.02 ? ink.warn : (ink.heat[0] as string);
  const inner = [
    [0.188, 4],
    [0.462, 3],
    [0.476, 3],
    [0.642, 1],
  ] as const;
  for (const [r, h] of inner) ring(ctx, { c, r: r * R, color: ink.heat[h] as string, alpha: 0.5 });
  ring(ctx, { c, r: 0.945 * R, color: outer, alpha: 0.85, gap });
  ring(ctx, { c, r: 0.965 * R, color: outer, alpha: 0.6, gap });
  ctx.fillStyle = outer;
  for (let i = 0; i < 256; i++) {
    const a = (TAU * i) / 256;
    const off = Math.abs(((a - TAU * 0.875 + TAU * 1.5) % TAU) - Math.PI);
    if (off < gap / 2) continue;
    const lift = broken && off < gap / 2 + 0.2 ? (1 - (off - gap / 2) / 0.2) * 0.022 * broken : 0;
    const r = (1.015 + lift) * R;
    ctx.globalAlpha = 0.9;
    ctx.beginPath();
    ctx.arc(c + r * Math.cos(a), c + r * Math.sin(a), Math.max(0.7, size / 520), 0, TAU);
    ctx.fill();
  }
}

/** Options of a small seal: a broken rim and the engraved share. */
export type Small = { readonly broken?: boolean; readonly sweep?: number };

/** Small seals keep a few strands only, so the shape stays readable instead of filling in. */
export function drawSmall(
  canvas: HTMLCanvasElement,
  size: number,
  hash: string,
  { broken = false, sweep = 1 }: Small = {},
): void {
  const ctx = fit(canvas, size);
  const ink = readInk();
  const set = figureOf(hash);
  const tiny = size < 90;
  ctx.globalCompositeOperation = tiny ? "source-over" : ink.mode;
  for (const layer of tiny ? [1, 2] : [0, 1, 2]) {
    strokeLayer(ctx, ink, {
      size,
      layer,
      from: set,
      to: set,
      mix: 0,
      sweep,
      strength: tiny ? 0.95 : 0.6,
      zoom: 1.4,
      most: tiny ? 3 : Number.POSITIVE_INFINITY,
    });
  }
  const c = size / 2;
  const color = broken ? ink.warn : (ink.heat[0] as string);
  if (sweep === 1)
    ring(ctx, {
      c,
      r: c * 0.95,
      color,
      alpha: 1,
      gap: broken ? TAU * 0.17 : 0,
      width: size > 90 ? 1.5 : 1.3,
    });
}

/** A footer disc with one engraved band per release; `progress` draws them one after another. */
export function drawReleaseDisc(
  canvas: HTMLCanvasElement,
  releases: readonly string[],
  progress = 1,
): void {
  const size = 132;
  const c = size / 2;
  const ctx = fit(canvas, size);
  const ink = readInk();
  const bands = releases.length;
  ctx.globalCompositeOperation = ink.mode;
  releases.forEach((version, band) => {
    const upto = Math.round(360 * Math.min(1, Math.max(0, progress * bands - band)));
    if (!upto) return;
    const rnd = seeded(`engram ${version}`);
    const lobes = 6 + Math.floor(rnd() * 8) + band * 3;
    const base = c * (0.14 + band * (0.768 / Math.max(1, bands - 1)));
    const amp = c * 0.04;
    ctx.strokeStyle = ink.heat[Math.round((band * 5) / Math.max(1, bands - 1))] as string;
    ctx.lineWidth = 0.6;
    ctx.globalAlpha = 0.85;
    for (let s = 0; s < 4; s++) {
      ctx.beginPath();
      for (let i = 0; i <= upto; i++) {
        const t = (TAU * i) / 360;
        const r = base + amp * Math.sin(lobes * t + (TAU * s) / 4);
        if (i) ctx.lineTo(c + r * Math.cos(t), c + r * Math.sin(t));
        else ctx.moveTo(c + r * Math.cos(t), c + r * Math.sin(t));
      }
      ctx.stroke();
    }
  });
}
