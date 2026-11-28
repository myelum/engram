/**
 * Static precomputed 3D GPU geometry & stage-matched structural filaments for the Engram Cortex.
 * Built once at WebGL mount into typed arrays (zero per-frame particle loops or buffer uploads).
 */

import type { ChamberId } from "./showcase-data.ts";

export const PARTICLE_COUNT = 5200;
export const EVO3_TILT_X = 0.54;

const TAU = Math.PI * 2;
const GOLDEN_ANGLE = 2.399963229728653;

export type ShapeKey =
  | "hero"
  | "evo0"
  | "evo1"
  | "evo2"
  | "evo3"
  | "evo4"
  | "inside"
  | "chamber-l1"
  | "chamber-l2"
  | "chamber-leases"
  | "chamber-handoffs"
  | "finale";

export const EVO_SHAPE_KEYS: readonly ShapeKey[] = ["evo0", "evo1", "evo2", "evo3", "evo4"];

export const ALL_SHAPE_KEYS: readonly ShapeKey[] = [
  "hero",
  "evo0",
  "evo1",
  "evo2",
  "evo3",
  "evo4",
  "inside",
  "chamber-l1",
  "chamber-l2",
  "chamber-leases",
  "chamber-handoffs",
  "finale",
];

/** Maps an Act III ChamberId to its precomputed GPU shape key. */
export function chamberToShapeKey(chamber: ChamberId): ShapeKey {
  switch (chamber) {
    case "l1-ledger":
      return "chamber-l1";
    case "l2-recall":
      return "chamber-l2";
    case "fenced-leases":
      return "chamber-leases";
    case "session-handoffs":
      return "chamber-handoffs";
  }
}

export type ShapeBuffers = {
  readonly positions: Float32Array;
  readonly params: Float32Array; // vec4(heat, size, alpha, role)
  readonly linePositions: Float32Array;
  readonly lineVertexCount: number;
  readonly desktopShiftX: number;
  readonly groupSpinSpeed: number;
  readonly swayAmplitude: number;
  readonly scanEnabled: boolean;
  readonly coolEnabled: boolean;
  readonly emberDrift: boolean;
};

/** Deterministic pseudo-random number in `[0, 1)` for particle `i` and channel `salt`. */
export function particleSeed(i: number, salt: number): number {
  const v = Math.sin((i + 1) * 12.9898 + salt * 78.233) * 43758.5453123;
  return v - Math.floor(v);
}

/** Precomputes static per-particle GPU seed channels `[swirlAng01, phase01, jitter01, speed01]`. */
export function buildParticleSeeds(): Float32Array {
  const seeds = new Float32Array(PARTICLE_COUNT * 4);
  for (let i = 0; i < PARTICLE_COUNT; i += 1) {
    const o = i * 4;
    seeds[o] = particleSeed(i, 29);
    seeds[o + 1] = particleSeed(i, 31);
    seeds[o + 2] = particleSeed(i, 37);
    seeds[o + 3] = particleSeed(i, 41);
  }
  return seeds;
}

function rotateX(x: number, y: number, z: number, angle: number): [number, number, number] {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [x, y * c - z * s, y * s + z * c];
}

function rotateY(x: number, y: number, z: number, angle: number): [number, number, number] {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [x * c + z * s, y, -x * s + z * c];
}

function setParticle(
  positions: Float32Array,
  params: Float32Array,
  i: number,
  x: number,
  y: number,
  z: number,
  heat: number,
  size: number,
  alpha: number,
  role = 0,
): void {
  const p3 = i * 3;
  const p4 = i * 4;
  positions[p3] = x;
  positions[p3 + 1] = y;
  positions[p3 + 2] = z;
  params[p4] = heat;
  params[p4 + 1] = size;
  params[p4 + 2] = alpha;
  params[p4 + 3] = role;
}

type LineBuilder = {
  readonly segs: number[];
  readonly push: (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => void;
  readonly pushCircle: (
    radius: number,
    segments: number,
    tiltX: number,
    spinY: number,
    offsetY?: number,
  ) => void;
  readonly finish: () => { readonly linePositions: Float32Array; readonly lineVertexCount: number };
};

function createLineBuilder(): LineBuilder {
  const segs: number[] = [];
  const push = (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => {
    segs.push(ax, ay, az, bx, by, bz);
  };
  const pushCircle = (
    radius: number,
    segments: number,
    tiltX: number,
    spinY: number,
    offsetY = 0,
  ) => {
    for (let s = 0; s < segments; s += 1) {
      const a0 = (s / segments) * TAU;
      const a1 = ((s + 1) / segments) * TAU;
      let [x0, y0, z0] = rotateX(Math.cos(a0) * radius, offsetY, Math.sin(a0) * radius, tiltX);
      [x0, y0, z0] = rotateY(x0, y0, z0, spinY);
      let [x1, y1, z1] = rotateX(Math.cos(a1) * radius, offsetY, Math.sin(a1) * radius, tiltX);
      [x1, y1, z1] = rotateY(x1, y1, z1, spinY);
      push(x0, y0, z0, x1, y1, z1);
    }
  };
  const finish = () => ({
    linePositions: new Float32Array(segs),
    lineVertexCount: Math.floor(segs.length / 3),
  });
  return { segs, push, pushCircle, finish };
}

/** Hero & Finale sculptural Cortex sphere with tightly hugging meridian particle streams. */
function buildOrbitalSphere(scale: number, desktopShiftX: number): ShapeBuffers {
  const positions = new Float32Array(PARTICLE_COUNT * 3);
  const params = new Float32Array(PARTICLE_COUNT * 4);
  const lines = createLineBuilder();

  const meridianTilts: readonly [number, number, number][] = [
    [116 * scale, 0.44, 0.2],
    [122 * scale, -0.62, 1.25],
    [128 * scale, 1.04, 2.35],
  ];

  for (let i = 0; i < PARTICLE_COUNT; i += 1) {
    const band = i % 10;
    if (band <= 2) {
      const u = particleSeed(i, 1) * 2 - 1;
      const phi = particleSeed(i, 2) * TAU;
      const r = (10 + particleSeed(i, 3) ** 0.58 * 48) * scale;
      const xy = Math.sqrt(Math.max(0, 1 - u * u)) * r;
      setParticle(
        positions,
        params,
        i,
        Math.cos(phi) * xy,
        u * r,
        Math.sin(phi) * xy,
        0.86 + particleSeed(i, 4) * 0.14,
        2.0 + particleSeed(i, 5) * 2.0,
        0.82 + particleSeed(i, 6) * 0.18,
      );
    } else if (band <= 7) {
      const n = Math.floor(i * 0.5);
      const total = PARTICLE_COUNT * 0.5;
      const yNorm = 1 - ((n % total) / total) * 2;
      const ringR = Math.sqrt(Math.max(0, 1 - yNorm * yNorm));
      const theta = GOLDEN_ANGLE * n;
      const r = (104 + (particleSeed(i, 7) - 0.5) * 14) * scale;
      const [rx, ry, rz] = rotateX(
        Math.cos(theta) * ringR * r,
        yNorm * r,
        Math.sin(theta) * ringR * r,
        0.24,
      );
      setParticle(
        positions,
        params,
        i,
        rx,
        ry,
        rz,
        0.24 + (0.48 - Math.abs(yNorm) * 0.34) + particleSeed(i, 8) * 0.14,
        1.5 + particleSeed(i, 9) * 1.6,
        0.6 + particleSeed(i, 10) * 0.32,
      );
    } else {
      const ringIdx = i % meridianTilts.length;
      const spec = meridianTilts[ringIdx] ?? meridianTilts[0];
      const rad = (spec?.[0] ?? 120) + (particleSeed(i, 12) - 0.5) * 6;
      const ang = particleSeed(i, 11) * TAU;
      let [px, py, pz] = rotateX(
        Math.cos(ang) * rad,
        (particleSeed(i, 13) - 0.5) * 5,
        Math.sin(ang) * rad,
        spec?.[1] ?? 0.44,
      );
      [px, py, pz] = rotateY(px, py, pz, spec?.[2] ?? 0);
      setParticle(
        positions,
        params,
        i,
        px,
        py,
        pz,
        0.2 + particleSeed(i, 14) * 0.42,
        1.3 + particleSeed(i, 15) * 1.3,
        0.5 + particleSeed(i, 16) * 0.32,
      );
    }
  }

  for (const [rad, tiltX, spinY] of meridianTilts) {
    lines.pushCircle(rad, 56, tiltX, spinY);
  }

  const { linePositions, lineVertexCount } = lines.finish();
  return {
    positions,
    params,
    linePositions,
    lineVertexCount,
    desktopShiftX,
    groupSpinSpeed: 0.08,
    swayAmplitude: 0,
    scanEnabled: false,
    coolEnabled: false,
    emberDrift: false,
  };
}

const FRACTURED_SHARDS: readonly (readonly [number, number, number])[] = [
  [-86, 56, -24],
  [-44, 72, 26],
  [16, 68, -18],
  [78, 52, 22],
  [-98, 6, 18],
  [-36, 14, -34],
  [26, 22, 32],
  [88, 2, -26],
  [-74, -46, -16],
  [-18, -32, 38],
  [44, -26, -22],
  [92, -52, 16],
  [-42, -76, 14],
  [30, -72, -14],
];

/** 00 · No Memory: dense warm-fading embers & fractured shards with broken stub links (NO empty rings). */
function buildNoMemoryShape(): ShapeBuffers {
  const positions = new Float32Array(PARTICLE_COUNT * 3);
  const params = new Float32Array(PARTICLE_COUNT * 4);
  const lines = createLineBuilder();

  for (let i = 0; i < PARTICLE_COUNT; i += 1) {
    if (i % 10 < 7) {
      // Dense jagged fractured shard clusters right in the focal gallery frame
      const shard = FRACTURED_SHARDS[i % FRACTURED_SHARDS.length] ?? FRACTURED_SHARDS[0];
      const u = particleSeed(i, 1) * 2 - 1;
      const a = particleSeed(i, 2) * TAU;
      const rad = Math.cbrt(particleSeed(i, 3)) * 22;
      const stretchX = 1.35;
      const stretchY = 0.72;
      const xy = Math.sqrt(Math.max(0, 1 - u * u)) * rad;
      const sx = (shard?.[0] ?? 0) + Math.cos(a) * xy * stretchX;
      const sy = (shard?.[1] ?? 0) + u * rad * stretchY - 6;
      const sz = (shard?.[2] ?? 0) + Math.sin(a) * xy;
      const edgeFade = 1 - Math.min(1, rad / 24);
      setParticle(
        positions,
        params,
        i,
        sx,
        sy,
        sz,
        0.12 + edgeFade * 0.48 + particleSeed(i, 4) * 0.14,
        1.55 + edgeFade * 1.45 + particleSeed(i, 5) * 0.8,
        0.58 + edgeFade * 0.34,
        0.85,
      );
    } else {
      // Drifting warm-fading loose embers peeling off around the fractured core
      const u = particleSeed(i, 7) * 2 - 1;
      const a = particleSeed(i, 8) * TAU;
      const rad = 36 + particleSeed(i, 9) ** 0.75 * 88;
      const xy = Math.sqrt(Math.max(0, 1 - u * u)) * rad;
      setParticle(
        positions,
        params,
        i,
        Math.cos(a) * xy * 1.15,
        u * rad * 0.85 - 6,
        Math.sin(a) * xy * 0.85,
        0.06 + particleSeed(i, 10) * 0.36,
        1.3 + particleSeed(i, 11) * 1.35,
        0.44 + particleSeed(i, 12) * 0.34,
        0.15,
      );
    }
  }

  // Short severed stub links extending only 36–48% toward neighboring shards (never closed loops!)
  const stubPairs: readonly (readonly [number, number])[] = [
    [0, 1],
    [1, 2],
    [2, 3],
    [0, 4],
    [4, 5],
    [5, 6],
    [6, 7],
    [4, 8],
    [5, 9],
    [6, 10],
    [7, 11],
    [8, 9],
    [9, 10],
    [10, 11],
    [8, 12],
    [9, 12],
    [10, 13],
    [11, 13],
    [1, 5],
    [2, 6],
    [3, 7],
    [12, 13],
  ];
  for (let idx = 0; idx < stubPairs.length; idx += 1) {
    const pair = stubPairs[idx];
    if (!pair) continue;
    const a = FRACTURED_SHARDS[pair[0]];
    const b = FRACTURED_SHARDS[pair[1]];
    if (!a || !b) continue;
    const frac = 0.34 + (idx % 3) * 0.06;
    const ax = a[0];
    const ay = a[1] - 6;
    const az = a[2];
    const bx = b[0];
    const by = b[1] - 6;
    const bz = b[2];
    // Broken stub from A that stops mid-air before reaching B
    lines.push(ax, ay, az, ax + (bx - ax) * frac, ay + (by - ay) * frac, az + (bz - az) * frac);
  }

  const { linePositions, lineVertexCount } = lines.finish();
  return {
    positions,
    params,
    linePositions,
    lineVertexCount,
    desktopShiftX: 88,
    groupSpinSpeed: 0.03,
    swayAmplitude: 0,
    scanEnabled: false,
    coolEnabled: false,
    emberDrift: true,
  };
}

const BEAD_NODES: readonly (readonly [number, number, number])[] = [
  [-100, 44, -18],
  [-94, -44, 24],
  [-38, 72, 18],
  [-34, 2, -28],
  [-42, -66, 14],
  [30, 52, -16],
  [36, -12, 34],
  [26, -70, -20],
  [96, 34, 22],
  [92, -40, -14],
];

const BEAD_EDGES: readonly (readonly [number, number])[] = [
  [0, 2],
  [0, 3],
  [1, 3],
  [1, 4],
  [2, 5],
  [3, 5],
  [3, 6],
  [4, 7],
  [5, 8],
  [6, 8],
  [6, 9],
  [7, 9],
  [2, 3],
  [5, 6],
];

/** 01 · Beads: 10 glowing 3D directed task DAG nodes + shimmering particles along real edges. */
function buildBeadsDagShape(): ShapeBuffers {
  const positions = new Float32Array(PARTICLE_COUNT * 3);
  const params = new Float32Array(PARTICLE_COUNT * 4);
  const lines = createLineBuilder();

  for (let i = 0; i < PARTICLE_COUNT; i += 1) {
    const slot = i % 20;
    if (slot < 14) {
      // Dense luminous DAG node cluster spheres
      const node = BEAD_NODES[i % BEAD_NODES.length] ?? BEAD_NODES[0];
      const u = particleSeed(i, 1) * 2 - 1;
      const a = particleSeed(i, 2) * TAU;
      const rad = Math.cbrt(particleSeed(i, 3)) * 18;
      const xy = Math.sqrt(Math.max(0, 1 - u * u)) * rad;
      const coreBoost = 1 - rad / 20;
      setParticle(
        positions,
        params,
        i,
        (node?.[0] ?? 0) + Math.cos(a) * xy,
        (node?.[1] ?? 0) + u * rad - 4,
        (node?.[2] ?? 0) + Math.sin(a) * xy,
        0.48 + coreBoost * 0.42 + particleSeed(i, 4) * 0.1,
        1.55 + coreBoost * 1.4 + particleSeed(i, 5) * 0.9,
        0.68 + coreBoost * 0.28,
      );
    } else if (slot < 18) {
      // Shimmering particles riding directly along the DAG connecting edges
      const edge = BEAD_EDGES[i % BEAD_EDGES.length] ?? BEAD_EDGES[0];
      const a = BEAD_NODES[edge?.[0] ?? 0] ?? BEAD_NODES[0];
      const b = BEAD_NODES[edge?.[1] ?? 1] ?? BEAD_NODES[1];
      const t = particleSeed(i, 6);
      setParticle(
        positions,
        params,
        i,
        (a?.[0] ?? 0) + ((b?.[0] ?? 0) - (a?.[0] ?? 0)) * t + (particleSeed(i, 7) - 0.5) * 3.5,
        (a?.[1] ?? 0) + ((b?.[1] ?? 0) - (a?.[1] ?? 0)) * t - 4 + (particleSeed(i, 8) - 0.5) * 3.5,
        (a?.[2] ?? 0) + ((b?.[2] ?? 0) - (a?.[2] ?? 0)) * t + (particleSeed(i, 9) - 0.5) * 3.5,
        0.64 + (1 - Math.abs(t - 0.5) * 2) * 0.24,
        1.35 + particleSeed(i, 10) * 1.0,
        0.62 + particleSeed(i, 11) * 0.28,
      );
    } else {
      // Subtle unverified stray context dust around the DAG
      const ang = particleSeed(i, 12) * TAU;
      const rad = 104 + particleSeed(i, 13) * 32;
      setParticle(
        positions,
        params,
        i,
        Math.cos(ang) * rad,
        (particleSeed(i, 14) - 0.5) * 130 - 4,
        Math.sin(ang) * rad * 0.6,
        0.2 + particleSeed(i, 15) * 0.22,
        1.15 + particleSeed(i, 16) * 0.9,
        0.34,
      );
    }
  }

  for (const [u, v] of BEAD_EDGES) {
    const a = BEAD_NODES[u];
    const b = BEAD_NODES[v];
    if (!a || !b) continue;
    lines.push(a[0], a[1] - 4, a[2], b[0], b[1] - 4, b[2]);
  }

  const { linePositions, lineVertexCount } = lines.finish();
  return {
    positions,
    params,
    linePositions,
    lineVertexCount,
    desktopShiftX: 88,
    groupSpinSpeed: 0,
    swayAmplitude: 0.26,
    scanEnabled: false,
    coolEnabled: false,
    emberDrift: false,
  };
}

/** 02 · Engram v1.0: 32-bucket SHA-256 Merkle pyramid with glowing parent->child edges. */
function buildMerklePyramidShape(): ShapeBuffers {
  const positions = new Float32Array(PARTICLE_COUNT * 3);
  const params = new Float32Array(PARTICLE_COUNT * 4);
  const lines = createLineBuilder();

  const apexY = 66;
  const midY = 4;
  const baseY = -58;
  const mapTilt = (x: number, y: number, z: number): [number, number, number] => {
    const [tx, ty, tz] = rotateX(x, y, z, 0.22);
    return [tx, ty - 8, tz];
  };

  for (let i = 0; i < PARTICLE_COUNT; i += 1) {
    const bucket = i % 32;
    const gx = (bucket % 8) - 3.5;
    const gz = Math.floor(bucket / 8) - 1.5;
    const bx = gx * 23;
    const bz = gz * 24;
    const midIdx = Math.floor(bucket / 8);
    const mx = (midIdx - 1.5) * 50;
    const mz = (midIdx % 2 === 0 ? -1 : 1) * 18;
    const band = i % 10;

    let lx: number;
    let ly: number;
    let lz: number;
    let heat: number;
    let size: number;
    let alpha: number;

    if (band === 0) {
      const u = particleSeed(i, 1) * 2 - 1;
      const phi = particleSeed(i, 2) * TAU;
      const rad = Math.cbrt(particleSeed(i, 3)) * 14;
      const xy = Math.sqrt(Math.max(0, 1 - u * u)) * rad;
      lx = Math.cos(phi) * xy;
      ly = apexY + u * rad;
      lz = Math.sin(phi) * xy;
      heat = 0.96 + particleSeed(i, 4) * 0.04;
      size = 2.1 + particleSeed(i, 5) * 1.4;
      alpha = 0.96;
    } else if (band <= 2) {
      const t = particleSeed(i, 4);
      lx = mx * t + (particleSeed(i, 5) - 0.5) * 3.5;
      ly = apexY + (midY - apexY) * t + (particleSeed(i, 6) - 0.5) * 3.5;
      lz = mz * t + (particleSeed(i, 7) - 0.5) * 3.5;
      heat = 0.86 - t * 0.14;
      size = 1.55 + particleSeed(i, 8) * 1.1;
      alpha = 0.78;
    } else if (band <= 4) {
      const t = particleSeed(i, 8);
      lx = mx + (bx - mx) * t + (particleSeed(i, 9) - 0.5) * 3.2;
      ly = midY + (baseY - midY) * t + (particleSeed(i, 10) - 0.5) * 3.2;
      lz = mz + (bz - mz) * t + (particleSeed(i, 11) - 0.5) * 3.2;
      heat = 0.7 - t * 0.14;
      size = 1.45 + particleSeed(i, 12) * 1.0;
      alpha = 0.72;
    } else {
      lx = bx + (particleSeed(i, 12) - 0.5) * 11;
      ly = baseY + (particleSeed(i, 13) - 0.5) * 11;
      lz = bz + (particleSeed(i, 14) - 0.5) * 11;
      heat = 0.62 + particleSeed(i, 15) * 0.32;
      size = 1.55 + particleSeed(i, 16) * 1.25;
      alpha = 0.74 + particleSeed(i, 17) * 0.22;
    }

    const [px, py, pz] = mapTilt(lx, ly, lz);
    setParticle(positions, params, i, px, py, pz, heat, size, alpha);
  }

  const [apX, apY, apZ] = mapTilt(0, apexY, 0);
  for (let m = 0; m < 4; m += 1) {
    const mx = (m - 1.5) * 50;
    const mz = (m % 2 === 0 ? -1 : 1) * 18;
    const [mpx, mpy, mpz] = mapTilt(mx, midY, mz);
    lines.push(apX, apY, apZ, mpx, mpy, mpz);
    for (let k = 0; k < 8; k += 1) {
      const bucket = m * 8 + k;
      const bx = ((bucket % 8) - 3.5) * 23;
      const bz = (Math.floor(bucket / 8) - 1.5) * 24;
      const [bpx, bpy, bpz] = mapTilt(bx, baseY, bz);
      lines.push(mpx, mpy, mpz, bpx, bpy, bpz);
    }
  }

  const { linePositions, lineVertexCount } = lines.finish();
  return {
    positions,
    params,
    linePositions,
    lineVertexCount,
    desktopShiftX: 88,
    groupSpinSpeed: 0.2,
    swayAmplitude: 0,
    scanEnabled: false,
    coolEnabled: false,
    emberDrift: false,
  };
}

const GIX_RING_RADII: readonly number[] = [28, 52, 76, 100, 124];

/** 03 · Engram v1.1: dense golden concentric gix index rings where particles populate every ring. */
function buildGixSweepRingsShape(): ShapeBuffers {
  const positions = new Float32Array(PARTICLE_COUNT * 3);
  const params = new Float32Array(PARTICLE_COUNT * 4);
  const lines = createLineBuilder();

  const totalRadiusSum = GIX_RING_RADII.reduce((acc, r) => acc + r, 0);
  const coreCount = Math.floor(PARTICLE_COUNT * 0.08);
  const ringParticles = PARTICLE_COUNT - coreCount;

  // Allocate particles proportionally to ring circumference so every ring is equally lush & dense
  const ringThresholds: number[] = [];
  let accum = 0;
  for (let rIdx = 0; rIdx < GIX_RING_RADII.length; rIdx += 1) {
    accum += ((GIX_RING_RADII[rIdx] ?? 50) / totalRadiusSum) * ringParticles;
    ringThresholds.push(Math.round(accum));
  }

  for (let i = 0; i < PARTICLE_COUNT; i += 1) {
    if (i < coreCount) {
      const u = particleSeed(i, 1) * 2 - 1;
      const phi = particleSeed(i, 2) * TAU;
      const rad = Math.cbrt(particleSeed(i, 3)) * 13;
      const xy = Math.sqrt(Math.max(0, 1 - u * u)) * rad;
      setParticle(
        positions,
        params,
        i,
        Math.cos(phi) * xy,
        u * rad,
        Math.sin(phi) * xy,
        0.92 + particleSeed(i, 4) * 0.08,
        1.9 + particleSeed(i, 5) * 1.4,
        0.9,
        -1,
      );
      continue;
    }

    const idx = i - coreCount;
    let ringIdx = GIX_RING_RADII.length - 1;
    for (let r = 0; r < ringThresholds.length; r += 1) {
      if (idx < (ringThresholds[r] ?? ringParticles)) {
        ringIdx = r;
        break;
      }
    }
    const baseRadius = GIX_RING_RADII[ringIdx] ?? 76;
    const angle = particleSeed(i, 2) * TAU;
    const radialSpread = (particleSeed(i, 3) - 0.5) * 5.2;
    const verticalSpread = (particleSeed(i, 4) - 0.5) * 4.4;
    const rad = baseRadius + radialSpread;
    const [rx, ry, rz] = rotateX(
      Math.cos(angle) * rad,
      verticalSpread,
      Math.sin(angle) * rad,
      EVO3_TILT_X,
    );
    setParticle(
      positions,
      params,
      i,
      rx,
      ry,
      rz,
      0.26 + (1 - ringIdx * 0.05) * 0.24 + particleSeed(i, 5) * 0.08,
      1.6 + particleSeed(i, 6) * 1.35,
      0.68 + particleSeed(i, 7) * 0.24,
      angle,
    );
  }

  for (const radius of GIX_RING_RADII) {
    lines.pushCircle(radius, 72, EVO3_TILT_X, 0);
  }

  const { linePositions, lineVertexCount } = lines.finish();
  return {
    positions,
    params,
    linePositions,
    lineVertexCount,
    desktopShiftX: 88,
    groupSpinSpeed: 0,
    swayAmplitude: 0,
    scanEnabled: true,
    coolEnabled: false,
    emberDrift: false,
  };
}

/** Static glowing radial scan beam + leading arc segments for 03 · Engram v1.1 (rotated on GPU). */
export function buildGixScanArcLines(): Float32Array {
  const lines = createLineBuilder();
  // Bright primary radial beam sweeping across all 5 rings along +X (angle = 0)
  lines.push(14, 0, 0, 126, 0, 0);
  // Subtle trailing arc sparks across each of the 5 rings behind the sweep beam
  const arcSteps = 8;
  const arcSpan = 0.42;
  for (const rad of GIX_RING_RADII) {
    for (let s = 0; s < arcSteps; s += 1) {
      const a0 = -(s / arcSteps) * arcSpan;
      const a1 = -((s + 1) / arcSteps) * arcSpan;
      lines.push(
        Math.cos(a0) * rad,
        0,
        Math.sin(a0) * rad,
        Math.cos(a1) * rad,
        0,
        Math.sin(a1) * rad,
      );
    }
  }
  return lines.finish().linePositions;
}

const READY_STORY_SATELLITES: readonly {
  readonly angle: number;
  readonly r: number;
  readonly y: number;
}[] = [
  { angle: 0.25, r: 118, y: 34 },
  { angle: 1.5, r: 122, y: -38 },
  { angle: 2.75, r: 114, y: 44 },
  { angle: 4.0, r: 124, y: -26 },
  { angle: 5.25, r: 116, y: 18 },
];

/** 04 · Engram v1.2: radiant multi-shell core + glowing amber filaments + 5 ready-story satellites. */
function buildV12FleetShape(): ShapeBuffers {
  const positions = new Float32Array(PARTICLE_COUNT * 3);
  const params = new Float32Array(PARTICLE_COUNT * 4);
  const lines = createLineBuilder();

  for (let i = 0; i < PARTICLE_COUNT; i += 1) {
    const slot = i % 10;
    if (slot < 6) {
      // Radiant multi-shell core (dense nucleus + two glowing shells)
      const n = i % 3120;
      const yNorm = 1 - (n / 3120) * 2;
      const ringR = Math.sqrt(Math.max(0, 1 - yNorm * yNorm));
      const theta = GOLDEN_ANGLE * n;
      const shellRad = slot < 2 ? 12 + particleSeed(i, 1) ** 0.55 * 28 : 54 + (slot % 2) * 18;
      const jitter = (particleSeed(i, 2) - 0.5) * 6;
      const r = shellRad + jitter;
      setParticle(
        positions,
        params,
        i,
        Math.cos(theta) * ringR * r,
        yNorm * r,
        Math.sin(theta) * ringR * r,
        0.74 + (slot < 2 ? 0.26 : particleSeed(i, 3) * 0.2),
        1.65 + particleSeed(i, 4) * 1.75,
        0.72 + particleSeed(i, 5) * 0.26,
      );
    } else if (slot === 6) {
      // Glowing amber filament particles bridging core -> each of the 5 satellites
      const sat = READY_STORY_SATELLITES[i % READY_STORY_SATELLITES.length];
      const cx = Math.cos(sat?.angle ?? 0) * (sat?.r ?? 118);
      const cy = sat?.y ?? 0;
      const cz = Math.sin(sat?.angle ?? 0) * (sat?.r ?? 118);
      const t = 0.22 + particleSeed(i, 6) * 0.72;
      setParticle(
        positions,
        params,
        i,
        cx * t + (particleSeed(i, 7) - 0.5) * 4,
        cy * t + (particleSeed(i, 8) - 0.5) * 4,
        cz * t + (particleSeed(i, 9) - 0.5) * 4,
        0.72 + t * 0.24,
        1.45 + particleSeed(i, 10) * 1.1,
        0.74,
      );
    } else {
      // 5 bright orbiting ready-story satellite clusters
      const sat = READY_STORY_SATELLITES[i % READY_STORY_SATELLITES.length];
      const cx = Math.cos(sat?.angle ?? 0) * (sat?.r ?? 118);
      const cy = sat?.y ?? 0;
      const cz = Math.sin(sat?.angle ?? 0) * (sat?.r ?? 118);
      const u = particleSeed(i, 11) * 2 - 1;
      const a = particleSeed(i, 12) * TAU;
      const r = Math.cbrt(particleSeed(i, 13)) * 17;
      const xy = Math.sqrt(Math.max(0, 1 - u * u)) * r;
      setParticle(
        positions,
        params,
        i,
        cx + Math.cos(a) * xy,
        cy + u * r,
        cz + Math.sin(a) * xy,
        0.68 + (1 - r / 18) * 0.3,
        1.6 + particleSeed(i, 14) * 1.45,
        0.72 + particleSeed(i, 15) * 0.24,
      );
    }
  }

  // Tight inner core meridian arcs + 5 tethers connecting core to the 5 ready-story satellites
  lines.pushCircle(74, 48, 0.48, 0.3);
  lines.pushCircle(74, 48, -0.58, 1.85);
  for (const sat of READY_STORY_SATELLITES) {
    lines.push(0, 0, 0, Math.cos(sat.angle) * sat.r, sat.y, Math.sin(sat.angle) * sat.r);
  }

  const { linePositions, lineVertexCount } = lines.finish();
  return {
    positions,
    params,
    linePositions,
    lineVertexCount,
    desktopShiftX: 88,
    groupSpinSpeed: 0.14,
    swayAmplitude: 0,
    scanEnabled: false,
    coolEnabled: false,
    emberDrift: false,
  };
}

/** Act III interior cathedral coupled live to Cooling Simulator via GPU `uCool` uniform. */
function buildInsideCathedralShape(): ShapeBuffers {
  const positions = new Float32Array(PARTICLE_COUNT * 3);
  const params = new Float32Array(PARTICLE_COUNT * 4);
  const lines = createLineBuilder();

  for (let i = 0; i < PARTICLE_COUNT; i += 1) {
    const isPinnedCore = i % 6 === 0;
    if (isPinnedCore) {
      const u = particleSeed(i, 1) * 2 - 1;
      const phi = particleSeed(i, 2) * TAU;
      const rad = 28 + particleSeed(i, 3) * 48;
      const xy = Math.sqrt(Math.max(0, 1 - u * u)) * rad;
      setParticle(
        positions,
        params,
        i,
        Math.cos(phi) * xy,
        u * rad,
        Math.sin(phi) * xy,
        0.94 + particleSeed(i, 4) * 0.06,
        2.1 + particleSeed(i, 5) * 1.7,
        0.82,
        1.0, // pinned invariant: immune to GPU cooling
      );
    } else {
      const halfLifeBias = 0.24 + particleSeed(i, 6) * 0.68;
      const ang = particleSeed(i, 7) * TAU;
      const shellRad = 104 + particleSeed(i, 8) * 136;
      const baseY = (particleSeed(i, 9) - 0.5) * 210;
      setParticle(
        positions,
        params,
        i,
        Math.cos(ang) * shellRad,
        baseY,
        Math.sin(ang) * shellRad,
        0.72 + particleSeed(i, 10) * 0.2,
        1.45 + particleSeed(i, 11) * 1.45,
        0.62 + particleSeed(i, 12) * 0.24,
        halfLifeBias,
      );
    }
  }

  lines.pushCircle(78, 48, 0.36, 0.2);
  lines.pushCircle(78, 48, -0.52, 1.6);

  const { linePositions, lineVertexCount } = lines.finish();
  return {
    positions,
    params,
    linePositions,
    lineVertexCount,
    desktopShiftX: 0,
    groupSpinSpeed: 0.05,
    swayAmplitude: 0,
    scanEnabled: false,
    coolEnabled: true,
    emberDrift: false,
  };
}

/** Builds one of the 4 zoomed-in Act III architectural chambers with tight structural filaments. */
function buildChamberShape(chamber: ChamberId): ShapeBuffers {
  const positions = new Float32Array(PARTICLE_COUNT * 3);
  const params = new Float32Array(PARTICLE_COUNT * 4);
  const lines = createLineBuilder();

  if (chamber === "l1-ledger") {
    for (let i = 0; i < PARTICLE_COUNT; i += 1) {
      const ring = i % 4;
      const ang = particleSeed(i, 1) * TAU;
      const rad = 102 + (particleSeed(i, 2) - 0.5) * 12;
      const y = (ring - 1.5) * 46 + (particleSeed(i, 3) - 0.5) * 6;
      const [rx, ry, rz] = rotateX(Math.cos(ang) * rad, y, Math.sin(ang) * rad, 0.36);
      setParticle(
        positions,
        params,
        i,
        rx,
        ry,
        rz,
        ring === 3 ? 0.96 : 0.48 + ring * 0.14,
        1.6 + particleSeed(i, 4) * 1.6,
        ring === 3 ? 0.9 : 0.64,
      );
    }
    for (let ring = 0; ring < 4; ring += 1) {
      lines.pushCircle(102, 56, 0.36, 0, (ring - 1.5) * 46);
    }
  } else if (chamber === "l2-recall") {
    for (let i = 0; i < PARTICLE_COUNT; i += 1) {
      const t = particleSeed(i, 1);
      const strand = i % 2;
      const isRung = i % 9 === 0;
      const angle = t * TAU * 2.5 + strand * Math.PI;
      const span = isRung ? particleSeed(i, 2) * 2 - 1 : 1;
      setParticle(
        positions,
        params,
        i,
        (t - 0.5) * 290,
        Math.sin(angle) * 60 * span,
        Math.cos(angle) * 60 * span,
        isRung ? 0.94 : strand === 0 ? 0.78 : 0.52,
        isRung ? 2.0 : 1.5 + particleSeed(i, 3) * 1.4,
        0.78,
      );
    }
    for (let r = 0; r < 18; r += 1) {
      const t = (r + 0.5) / 18;
      const a = t * TAU * 2.5;
      const lx = (t - 0.5) * 290;
      lines.push(lx, Math.sin(a) * 60, Math.cos(a) * 60, lx, -Math.sin(a) * 60, -Math.cos(a) * 60);
    }
  } else if (chamber === "fenced-leases") {
    for (let i = 0; i < PARTICLE_COUNT; i += 1) {
      if (i % 3 === 0) {
        const u = particleSeed(i, 1) * 2 - 1;
        const phi = particleSeed(i, 2) * TAU;
        const r = 40 * Math.cbrt(particleSeed(i, 3));
        const xy = Math.sqrt(Math.max(0, 1 - u * u)) * r;
        setParticle(
          positions,
          params,
          i,
          Math.cos(phi) * xy,
          u * r,
          Math.sin(phi) * xy,
          0.44 + particleSeed(i, 4) * 0.22,
          1.7,
          0.68,
        );
      } else {
        const tail = particleSeed(i, 5) ** 1.8;
        const angle = -tail * 3.1;
        const spread = (1 - tail) * 14;
        const [rx, ry, rz] = rotateX(
          Math.cos(angle) * 128,
          (particleSeed(i, 6) - 0.5) * spread,
          Math.sin(angle) * 128,
          0.48,
        );
        setParticle(
          positions,
          params,
          i,
          rx,
          ry,
          rz,
          Math.max(0.22, 1 - tail * 0.72),
          1.6 + (1 - tail) * 2.2,
          0.92 * (1 - tail * 0.72),
        );
      }
    }
    lines.pushCircle(128, 64, 0.48, 0);
  } else {
    // session-handoffs: 4,096-token thermal funnel streaming outer context into golden core
    for (let i = 0; i < PARTICLE_COUNT; i += 1) {
      const stream = i % 8;
      const t = particleSeed(i, 1);
      const baseAngle = (stream / 8) * TAU + t * 1.9;
      const radius = 185 * (1 - t) + 18 * t;
      const [rx, ry, rz] = rotateX(
        Math.cos(baseAngle) * radius,
        (particleSeed(i, 2) - 0.5) * 22 * (1 - t * 0.6),
        Math.sin(baseAngle) * radius,
        0.56,
      );
      setParticle(
        positions,
        params,
        i,
        rx,
        ry,
        rz,
        0.4 + t * 0.6,
        1.4 + t * 2.0,
        Math.sin(t * Math.PI) * 0.8 + 0.18,
      );
    }
    for (let s = 0; s < 8; s += 1) {
      for (let step = 0; step < 6; step += 1) {
        const t0 = step / 6;
        const t1 = (step + 1) / 6;
        const a0 = (s / 8) * TAU + t0 * 1.9;
        const a1 = (s / 8) * TAU + t1 * 1.9;
        const r0 = 185 * (1 - t0) + 18 * t0;
        const r1 = 185 * (1 - t1) + 18 * t1;
        const [x0, y0, z0] = rotateX(Math.cos(a0) * r0, 0, Math.sin(a0) * r0, 0.56);
        const [x1, y1, z1] = rotateX(Math.cos(a1) * r1, 0, Math.sin(a1) * r1, 0.56);
        lines.push(x0, y0, z0, x1, y1, z1);
      }
    }
  }

  const { linePositions, lineVertexCount } = lines.finish();
  return {
    positions,
    params,
    linePositions,
    lineVertexCount,
    desktopShiftX: 0,
    groupSpinSpeed: chamber === "fenced-leases" ? 0.55 : 0.18,
    swayAmplitude: 0,
    scanEnabled: false,
    coolEnabled: false,
    emberDrift: false,
  };
}

/** Precomputes all 12 static GPU shape buffers once at engine initialization. */
export function buildAllShapeBuffers(): Readonly<Record<ShapeKey, ShapeBuffers>> {
  return {
    hero: buildOrbitalSphere(0.94, 90),
    evo0: buildNoMemoryShape(),
    evo1: buildBeadsDagShape(),
    evo2: buildMerklePyramidShape(),
    evo3: buildGixSweepRingsShape(),
    evo4: buildV12FleetShape(),
    inside: buildInsideCathedralShape(),
    "chamber-l1": buildChamberShape("l1-ledger"),
    "chamber-l2": buildChamberShape("l2-recall"),
    "chamber-leases": buildChamberShape("fenced-leases"),
    "chamber-handoffs": buildChamberShape("session-handoffs"),
    finale: buildOrbitalSphere(1.02, 0),
  };
}
