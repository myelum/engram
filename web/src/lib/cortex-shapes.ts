/**
 * Pure 3D target geometry generators for the Engram Cortex WebGL particle & synaptic-line engine.
 * Maps deterministic particle indices (`0..PARTICLE_COUNT-1`) into continuous 3D coordinates,
 * thermal heat weights, sizes, and alpha across all 4 Acts, 5 Evolution stages, and 4 Chambers.
 */

import type { ChamberId } from "./showcase-data.ts";

export const PARTICLE_COUNT = 5200;
export const SYNAPSE_COUNT = 168;

const TAU = Math.PI * 2;
const GOLDEN_ANGLE = 2.399963229728653;

export type SceneAct = "hero" | "evolution" | "inside" | "cooling" | "finale" | "gateway";

export type ParticleTarget = {
  x: number;
  y: number;
  z: number;
  heat: number; // 0..1 mapped across thermal palette
  size: number;
  alpha: number;
};

export type ShapeContext = {
  readonly act: SceneAct;
  readonly time: number;
  readonly evolutionPhase: number; // 0..4 continuous
  readonly activeChamber: ChamberId | null;
  readonly coolingDay: number; // 0..60
  readonly aspect: number;
};

/** Deterministic pseudo-random value in `[0, 1)` for particle `i` and channel `salt`. */
export function particleSeed(i: number, salt: number): number {
  const v = Math.sin((i + 1) * 12.9898 + salt * 78.233) * 43758.5453123;
  return v - Math.floor(v);
}

function smoothstep(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

function rotateY(x: number, y: number, z: number, angle: number): [number, number, number] {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [x * c + z * s, y, -x * s + z * c];
}

function rotateX(x: number, y: number, z: number, angle: number): [number, number, number] {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [x, y * c - z * s, y * s + z * c];
}

/** Hero & Finale sphere: pulsing SHA-256 core + nested golden Fibonacci shells + outer halo. */
function writeOrbitalSphere(
  i: number,
  time: number,
  offsetX: number,
  scale: number,
  out: ParticleTarget,
): void {
  const band = i % 10;
  const breathe = 1 + Math.sin(time * 0.65 + (i % 17) * 0.14) * 0.025;

  if (band <= 2) {
    // Dense incandescent SHA-256 inner nucleus
    const u = particleSeed(i, 1) * 2 - 1;
    const phi = particleSeed(i, 2) * TAU + time * 0.18;
    const r = (12 + particleSeed(i, 3) ** 0.58 * 54) * scale * breathe;
    const xy = Math.sqrt(Math.max(0, 1 - u * u)) * r;
    const [rx, ry, rz] = rotateY(Math.cos(phi) * xy, u * r, Math.sin(phi) * xy, time * 0.12);
    out.x = offsetX + rx;
    out.y = ry;
    out.z = rz;
    out.heat = 0.86 + particleSeed(i, 4) * 0.14;
    out.size = 2.0 + particleSeed(i, 5) * 2.1;
    out.alpha = 0.78 + particleSeed(i, 6) * 0.22;
    return;
  }

  if (band <= 7) {
    // Primary cortex shell (Fibonacci distribution with gentle meridian flow)
    const n = Math.floor(i * 0.5);
    const total = PARTICLE_COUNT * 0.5;
    const yNorm = 1 - ((n % total) / total) * 2;
    const ringR = Math.sqrt(Math.max(0, 1 - yNorm * yNorm));
    const theta = GOLDEN_ANGLE * n + time * 0.08;
    const radialJitter = 112 + (particleSeed(i, 7) - 0.5) * 18;
    const r = radialJitter * scale * breathe;
    const [rx, ry, rz] = rotateX(
      Math.cos(theta) * ringR * r,
      yNorm * r,
      Math.sin(theta) * ringR * r,
      0.24,
    );
    out.x = offsetX + rx;
    out.y = ry;
    out.z = rz;
    out.heat = 0.52 + (0.48 - Math.abs(yNorm) * 0.36) + particleSeed(i, 8) * 0.14;
    out.size = 1.45 + particleSeed(i, 9) * 1.65;
    out.alpha = 0.56 + particleSeed(i, 10) * 0.34;
    return;
  }

  // Outer atmospheric memory filaments / orbital meridians
  const ring = i % 3;
  const ang = particleSeed(i, 11) * TAU + time * (0.06 + ring * 0.025);
  const rad = (140 + ring * 18 + (particleSeed(i, 12) - 0.5) * 12) * scale;
  let px = Math.cos(ang) * rad;
  let py = (particleSeed(i, 13) - 0.5) * 10 * scale;
  let pz = Math.sin(ang) * rad;
  [px, py, pz] = rotateX(px, py, pz, ring === 0 ? 0.45 : ring === 1 ? -0.62 : 1.05);
  [px, py, pz] = rotateY(px, py, pz, ring * 1.1 + time * 0.05);
  out.x = offsetX + px;
  out.y = py;
  out.z = pz;
  out.heat = 0.32 + particleSeed(i, 14) * 0.42;
  out.size = 1.1 + particleSeed(i, 15) * 1.25;
  out.alpha = 0.36 + particleSeed(i, 16) * 0.3;
}

const BEAD_NODES: readonly (readonly [number, number, number])[] = [
  [-125, 55, -25],
  [-118, -52, 30],
  [-48, 84, 22],
  [-42, 4, -36],
  [-50, -78, 16],
  [36, 62, -20],
  [44, -14, 42],
  [32, -84, -24],
  [118, 42, 26],
  [114, -48, -18],
];

const FLEET_SATELLITES: readonly {
  readonly angle: number;
  readonly r: number;
  readonly y: number;
}[] = [
  { angle: 0.2, r: 158, y: 38 },
  { angle: 1.25, r: 165, y: -44 },
  { angle: 2.3, r: 150, y: 52 },
  { angle: 3.35, r: 168, y: -26 },
  { angle: 4.4, r: 154, y: 28 },
  { angle: 5.45, r: 162, y: -50 },
];

function writeEvolutionStagePoint(
  stage: number,
  i: number,
  time: number,
  offsetX: number,
  out: ParticleTarget,
): void {
  if (stage === 0) {
    // 00: No Memory — unanchored drifting cloud dissolving toward edges
    const drift = time * (0.14 + particleSeed(i, 21) * 0.2);
    const x = (particleSeed(i, 1) - 0.5) * 440 + Math.sin(drift + i * 0.13) * 22;
    const y = (particleSeed(i, 2) - 0.5) * 280 + Math.cos(drift * 0.85 + i * 0.17) * 18;
    const z = (particleSeed(i, 3) - 0.5) * 260;
    out.x = offsetX + x;
    out.y = y;
    out.z = z;
    out.heat = 0.08 + particleSeed(i, 4) * 0.24;
    out.size = 1.15 + particleSeed(i, 5) * 1.4;
    out.alpha = 0.26 + particleSeed(i, 6) * 0.34;
    return;
  }

  if (stage === 1) {
    // 01: Beads — 10 floating DAG cluster spheres + detached stray context dust
    if (i % 5 === 0) {
      const ang = particleSeed(i, 7) * TAU + time * 0.06;
      const rad = 165 + particleSeed(i, 8) * 75;
      out.x = offsetX + Math.cos(ang) * rad;
      out.y = (particleSeed(i, 9) - 0.5) * 210;
      out.z = Math.sin(ang) * rad * 0.7;
      out.heat = 0.14 + particleSeed(i, 10) * 0.2;
      out.size = 1.1 + particleSeed(i, 11) * 1.1;
      out.alpha = 0.25;
      return;
    }
    const node = BEAD_NODES[i % BEAD_NODES.length] ?? BEAD_NODES[0];
    const u = particleSeed(i, 12) * 2 - 1;
    const a = particleSeed(i, 13) * TAU;
    const r = Math.cbrt(particleSeed(i, 14)) * 22;
    const xy = Math.sqrt(Math.max(0, 1 - u * u)) * r;
    const [rx, ry, rz] = rotateY(
      (node?.[0] ?? 0) + Math.cos(a) * xy,
      (node?.[1] ?? 0) + u * r,
      (node?.[2] ?? 0) + Math.sin(a) * xy,
      Math.sin(time * 0.25) * 0.22,
    );
    out.x = offsetX + rx;
    out.y = ry;
    out.z = rz;
    out.heat = 0.34 + particleSeed(i, 15) * 0.34;
    out.size = 1.4 + particleSeed(i, 16) * 1.5;
    out.alpha = 0.58 + particleSeed(i, 17) * 0.26;
    return;
  }

  if (stage === 2) {
    // 02: Engram v1.0 — 32-bucket SHA-256 Merkle lattice (apex -> 4 mid -> 32 buckets)
    const bucket = i % 32;
    const gx = (bucket % 8) - 3.5;
    const gz = Math.floor(bucket / 8) - 1.5;
    const bx = gx * 24;
    const by = -62;
    const bz = gz * 26;
    const midIdx = Math.floor(bucket / 8);
    const mx = (midIdx - 1.5) * 52;
    const my = -2;
    const mz = (midIdx % 2 === 0 ? -1 : 1) * 20;
    const apexY = 62;
    const band = i % 10;
    let lx: number;
    let ly: number;
    let lz: number;
    let heat: number;

    if (band === 0) {
      // SHA-256 HEAD apex
      const u = particleSeed(i, 1) * 2 - 1;
      const phi = particleSeed(i, 2) * TAU;
      const rad = Math.cbrt(particleSeed(i, 3)) * 13;
      const xy = Math.sqrt(Math.max(0, 1 - u * u)) * rad;
      lx = Math.cos(phi) * xy;
      ly = apexY + u * rad;
      lz = Math.sin(phi) * xy;
      heat = 0.98;
    } else if (band <= 2) {
      const t = particleSeed(i, 4);
      lx = mx * t + (particleSeed(i, 5) - 0.5) * 4;
      ly = apexY + (my - apexY) * t + (particleSeed(i, 6) - 0.5) * 4;
      lz = mz * t + (particleSeed(i, 7) - 0.5) * 4;
      heat = 0.8 - t * 0.16;
    } else if (band <= 4) {
      const t = particleSeed(i, 8);
      lx = mx + (bx - mx) * t + (particleSeed(i, 9) - 0.5) * 3.5;
      ly = my + (by - my) * t + (particleSeed(i, 10) - 0.5) * 3.5;
      lz = mz + (bz - mz) * t + (particleSeed(i, 11) - 0.5) * 3.5;
      heat = 0.64 - t * 0.12;
    } else {
      // 32 bucket crystal cells
      lx = bx + (particleSeed(i, 12) - 0.5) * 10;
      ly = by + (particleSeed(i, 13) - 0.5) * 10;
      lz = bz + (particleSeed(i, 14) - 0.5) * 10;
      heat = 0.6 + particleSeed(i, 15) * 0.3;
    }
    const [rx, ry, rz] = rotateY(lx, ly, lz, time * 0.2);
    const [tx, ty, tz] = rotateX(rx, ry, rz, 0.22);
    out.x = offsetX + tx;
    out.y = ty - 14;
    out.z = tz;
    out.heat = heat;
    out.size = band === 0 ? 2.2 : 1.45 + particleSeed(i, 16) * 1.3;
    out.alpha = band === 0 ? 0.94 : 0.66 + particleSeed(i, 17) * 0.24;
    return;
  }

  if (stage === 3) {
    // 03: Engram v1.1 — high-velocity concentric gix index sweep rings
    const ring = i % 5;
    const radius = 40 + ring * 34 + (particleSeed(i, 1) - 0.5) * 7;
    const speed = (0.58 - ring * 0.08) * (ring % 2 === 0 ? 1 : -1);
    const angle = particleSeed(i, 2) * TAU + time * speed;
    const sweepHead = (time * 1.35) % TAU;
    const delta = Math.abs(Math.atan2(Math.sin(angle - sweepHead), Math.cos(angle - sweepHead)));
    const pulse = Math.max(0, 1 - delta / 0.85);
    const [rx, ry, rz] = rotateX(
      Math.cos(angle) * radius,
      (particleSeed(i, 3) - 0.5) * (8 + ring * 2),
      Math.sin(angle) * radius,
      0.52 + ring * 0.04,
    );
    out.x = offsetX + rx;
    out.y = ry;
    out.z = rz;
    out.heat = Math.min(1, 0.45 + pulse * 0.55);
    out.size = 1.4 + pulse * 2.1 + particleSeed(i, 4) * 1.1;
    out.alpha = 0.48 + pulse * 0.48;
    return;
  }

  // 04: Engram v1.2 — Radiant multi-orbital core + 6 fleet satellites
  if (i % 10 < 6) {
    const n = i % 3120;
    const yNorm = 1 - (n / 3120) * 2;
    const ringR = Math.sqrt(Math.max(0, 1 - yNorm * yNorm));
    const theta = GOLDEN_ANGLE * n + time * 0.14;
    const rad = (28 + particleSeed(i, 1) ** 0.5 * 78) * (1 + Math.sin(time * 0.8) * 0.03);
    const [rx, ry, rz] = rotateY(
      Math.cos(theta) * ringR * rad,
      yNorm * rad,
      Math.sin(theta) * ringR * rad,
      time * 0.1,
    );
    out.x = offsetX + rx;
    out.y = ry;
    out.z = rz;
    out.heat = 0.72 + particleSeed(i, 2) * 0.28;
    out.size = 1.7 + particleSeed(i, 3) * 1.9;
    out.alpha = 0.68 + particleSeed(i, 4) * 0.28;
    return;
  }
  const sat = FLEET_SATELLITES[i % FLEET_SATELLITES.length] ?? FLEET_SATELLITES[0];
  const orbitAngle = (sat?.angle ?? 0) + time * 0.16;
  const cx = Math.cos(orbitAngle) * (sat?.r ?? 160);
  const cy = sat?.y ?? 0;
  const cz = Math.sin(orbitAngle) * (sat?.r ?? 160);
  const u = particleSeed(i, 5) * 2 - 1;
  const a = particleSeed(i, 6) * TAU;
  const r = Math.cbrt(particleSeed(i, 7)) * 18;
  const xy = Math.sqrt(Math.max(0, 1 - u * u)) * r;
  out.x = offsetX + cx + Math.cos(a) * xy;
  out.y = cy + u * r;
  out.z = cz + Math.sin(a) * xy;
  out.heat = 0.56 + particleSeed(i, 8) * 0.32;
  out.size = 1.4 + particleSeed(i, 9) * 1.5;
  out.alpha = 0.62 + particleSeed(i, 10) * 0.28;
}

/** Inside-the-Engram chambers & live cooling thermal interior. */
function writeInsideOrChamber(
  chamber: ChamberId | null,
  coolingDay: number,
  i: number,
  time: number,
  out: ParticleTarget,
): void {
  if (chamber === "l1-ledger") {
    // 4 stacked snapshot strata rings (A, B, C, R)
    const ring = i % 4;
    const ang = particleSeed(i, 1) * TAU + time * (0.2 + ring * 0.04);
    const rad = 108 + particleSeed(i, 2) ** 2 * 24;
    const y = (ring - 1.5) * 52 + (particleSeed(i, 3) - 0.5) * 8;
    const [rx, ry, rz] = rotateX(Math.cos(ang) * rad, y, Math.sin(ang) * rad, 0.36);
    out.x = rx;
    out.y = ry;
    out.z = rz;
    out.heat = ring === 3 ? 0.96 : 0.42 + ring * 0.14;
    out.size = 1.6 + particleSeed(i, 4) * 1.8;
    out.alpha = ring === 3 ? 0.88 : 0.56;
    return;
  }

  if (chamber === "l2-recall") {
    // Verified double helix of code spans & blob-check rungs
    const t = particleSeed(i, 1);
    const strand = i % 2;
    const isRung = i % 9 === 0;
    const angle = t * TAU * 2.5 + time * 0.55 + strand * Math.PI;
    const span = isRung ? particleSeed(i, 2) * 2 - 1 : 1;
    const lx = (t - 0.5) * 320;
    const ly = Math.sin(angle) * 66 * span;
    const lz = Math.cos(angle) * 66 * span;
    const [rx, ry, rz] = rotateY(lx, ly, lz, Math.sin(time * 0.2) * 0.24);
    out.x = rx;
    out.y = ry;
    out.z = rz;
    out.heat = isRung ? 0.92 : strand === 0 ? 0.74 : 0.48;
    out.size = isRung ? 2.0 : 1.5 + particleSeed(i, 3) * 1.5;
    out.alpha = 0.72;
    return;
  }

  if (chamber === "fenced-leases") {
    // Central story nucleus + single blazing epoch-fenced orbital comet
    if (i % 3 === 0) {
      const u = particleSeed(i, 1) * 2 - 1;
      const phi = particleSeed(i, 2) * TAU + time * 0.18;
      const r = 42 * Math.cbrt(particleSeed(i, 3));
      const xy = Math.sqrt(Math.max(0, 1 - u * u)) * r;
      out.x = Math.cos(phi) * xy;
      out.y = u * r;
      out.z = Math.sin(phi) * xy;
      out.heat = 0.32 + particleSeed(i, 4) * 0.2;
      out.size = 1.6;
      out.alpha = 0.55;
      return;
    }
    const tail = particleSeed(i, 5) ** 1.8;
    const angle = time * 0.9 - tail * 2.9;
    const spread = (1 - tail) * 16;
    const [rx, ry, rz] = rotateX(
      Math.cos(angle) * 136,
      (particleSeed(i, 6) - 0.5) * spread,
      Math.sin(angle) * 136,
      0.48,
    );
    out.x = rx;
    out.y = ry;
    out.z = rz;
    out.heat = Math.max(0.18, 1 - tail * 0.78);
    out.size = 1.5 + (1 - tail) * 2.4;
    out.alpha = 0.88 * (1 - tail * 0.76);
    return;
  }

  if (chamber === "session-handoffs") {
    // 4,096-token thermal funnel streaming outer context into golden core
    const stream = i % 8;
    const t = (particleSeed(i, 1) + time * (0.09 + (stream % 3) * 0.03)) % 1;
    const baseAngle = (stream / 8) * TAU + t * 1.9 + time * 0.1;
    const radius = 210 * (1 - t) + 18 * t;
    const [rx, ry, rz] = rotateX(
      Math.cos(baseAngle) * radius,
      (particleSeed(i, 2) - 0.5) * 26 * (1 - t * 0.6),
      Math.sin(baseAngle) * radius,
      0.56,
    );
    out.x = rx;
    out.y = ry;
    out.z = rz;
    out.heat = 0.35 + t * 0.65;
    out.size = 1.3 + t * 2.1;
    out.alpha = Math.sin(t * Math.PI) * 0.82 + 0.14;
    return;
  }

  // Interior cathedral coupled live to Cooling Simulator `coolingDay` (0..60)
  const coolFactor = Math.min(1, Math.max(0, coolingDay / 60));
  const isPinnedCore = i % 7 === 0;

  if (isPinnedCore) {
    // Pinned invariants stay molten white-gold & buoyant near center
    const u = particleSeed(i, 1) * 2 - 1;
    const phi = particleSeed(i, 2) * TAU + time * 0.14;
    const rad = 44 + particleSeed(i, 3) * 46;
    const xy = Math.sqrt(Math.max(0, 1 - u * u)) * rad;
    out.x = Math.cos(phi) * xy;
    out.y = u * rad + Math.sin(time * 0.7 + i) * 6;
    out.z = Math.sin(phi) * xy;
    out.heat = 0.94 + particleSeed(i, 4) * 0.06;
    out.size = 2.1 + particleSeed(i, 5) * 1.8;
    out.alpha = 0.78;
    return;
  }

  // Unpinned interior particles cool and settle gently downward as days pass
  const halfLifeBias = 0.25 + particleSeed(i, 6) * 0.75;
  const warmth = Math.max(0.03, Math.exp(-coolFactor * (2.6 / halfLifeBias)));
  const ang = particleSeed(i, 7) * TAU + time * (0.04 + warmth * 0.11);
  const shellRad = 120 + particleSeed(i, 8) * 160;
  const baseY = (particleSeed(i, 9) - 0.5) * 240;
  const sedimentY = -148 + particleSeed(i, 10) ** 2 * 38;
  const y = baseY * warmth + sedimentY * (1 - warmth) + Math.sin(time * 0.4 + i * 0.1) * 6 * warmth;
  out.x = Math.cos(ang) * shellRad;
  out.y = y;
  out.z = Math.sin(ang) * shellRad;
  out.heat = warmth * 0.88;
  out.size = 1.15 + warmth * 1.9;
  out.alpha = 0.24 + warmth * 0.54;
}

const SCRATCH_A: ParticleTarget = { x: 0, y: 0, z: 0, heat: 0.5, size: 1.5, alpha: 0.5 };
const SCRATCH_B: ParticleTarget = { x: 0, y: 0, z: 0, heat: 0.5, size: 1.5, alpha: 0.5 };

/** Computes the exact 3D wish position, heat, size, and alpha for particle `i` this frame. */
export function evaluateParticleTarget(i: number, ctx: ShapeContext, out: ParticleTarget): void {
  const desktopShift = ctx.aspect >= 1.15 ? 96 : 0;

  if (ctx.act === "hero") {
    writeOrbitalSphere(i, ctx.time, desktopShift, 0.94, out);
    return;
  }

  if (ctx.act === "finale" || ctx.act === "gateway") {
    writeOrbitalSphere(i, ctx.time, 0, ctx.act === "gateway" ? 0.92 : 1.04, out);
    return;
  }

  if (ctx.act === "evolution") {
    const clamped = Math.max(0, Math.min(4, ctx.evolutionPhase));
    const lower = Math.min(3, Math.floor(clamped));
    const upper = lower + 1;
    const frac = smoothstep(clamped - lower);
    const evoOffset = ctx.aspect >= 1.15 ? 98 : 0;
    if (frac <= 0.001) {
      writeEvolutionStagePoint(lower, i, ctx.time, evoOffset, out);
      return;
    }
    if (frac >= 0.999) {
      writeEvolutionStagePoint(upper, i, ctx.time, evoOffset, out);
      return;
    }
    writeEvolutionStagePoint(lower, i, ctx.time, evoOffset, SCRATCH_A);
    writeEvolutionStagePoint(upper, i, ctx.time, evoOffset, SCRATCH_B);
    const swirl = Math.sin(frac * Math.PI) * 18;
    const ang = particleSeed(i, 29) * TAU;
    out.x = SCRATCH_A.x + (SCRATCH_B.x - SCRATCH_A.x) * frac + Math.cos(ang) * swirl;
    out.y = SCRATCH_A.y + (SCRATCH_B.y - SCRATCH_A.y) * frac + Math.sin(ang) * swirl;
    out.z = SCRATCH_A.z + (SCRATCH_B.z - SCRATCH_A.z) * frac;
    out.heat = SCRATCH_A.heat + (SCRATCH_B.heat - SCRATCH_A.heat) * frac;
    out.size = SCRATCH_A.size + (SCRATCH_B.size - SCRATCH_A.size) * frac;
    out.alpha = SCRATCH_A.alpha + (SCRATCH_B.alpha - SCRATCH_A.alpha) * frac;
    return;
  }

  // Act III: Inside the Engram & Cooling Memory Simulator
  writeInsideOrChamber(
    ctx.act === "inside" ? ctx.activeChamber : null,
    ctx.coolingDay,
    i,
    ctx.time,
    out,
  );
}

/** Updates the 3D synaptic filament & meridian wireframe buffer for the active Act/Stage. */
export function writeSynapseSegments(ctx: ShapeContext, positions: Float32Array): void {
  const desktopShift = ctx.aspect >= 1.15 ? 96 : 0;
  let cursor = 0;
  const pushSeg = (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => {
    if (cursor + 6 > positions.length) return;
    positions[cursor] = ax;
    positions[cursor + 1] = ay;
    positions[cursor + 2] = az;
    positions[cursor + 3] = bx;
    positions[cursor + 4] = by;
    positions[cursor + 5] = bz;
    cursor += 6;
  };

  if (ctx.act === "evolution" && Math.round(ctx.evolutionPhase) === 1) {
    // Beads DAG edges
    const edges: readonly (readonly [number, number])[] = [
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
    ];
    const evoX = ctx.aspect >= 1.15 ? 92 : 0;
    const rot = Math.sin(ctx.time * 0.25) * 0.22;
    for (const [u, v] of edges) {
      const a = BEAD_NODES[u];
      const b = BEAD_NODES[v];
      if (!a || !b) continue;
      const [ax, ay, az] = rotateY(a[0], a[1], a[2], rot);
      const [bx, by, bz] = rotateY(b[0], b[1], b[2], rot);
      pushSeg(evoX + ax, ay, az, evoX + bx, by, bz);
    }
  } else if (ctx.act === "evolution" && Math.round(ctx.evolutionPhase) === 2) {
    // Merkle apex -> 4 mid -> 32 buckets wireframe matching scaled right-gallery framing
    const evoX = ctx.aspect >= 1.15 ? 98 : 0;
    const spin = ctx.time * 0.2;
    const mapPt = (x: number, y: number, z: number): [number, number, number] => {
      const [rx, ry, rz] = rotateY(x, y, z, spin);
      const [tx, ty, tz] = rotateX(rx, ry, rz, 0.22);
      return [evoX + tx, ty - 14, tz];
    };
    const [apX, apY, apZ] = mapPt(0, 62, 0);
    for (let m = 0; m < 4; m += 1) {
      const mx = (m - 1.5) * 52;
      const mz = (m % 2 === 0 ? -1 : 1) * 20;
      const [mpx, mpy, mpz] = mapPt(mx, -2, mz);
      pushSeg(apX, apY, apZ, mpx, mpy, mpz);
      for (let k = 0; k < 8; k += 1) {
        const bucket = m * 8 + k;
        const bx = ((bucket % 8) - 3.5) * 24;
        const bz = (Math.floor(bucket / 8) - 1.5) * 26;
        const [bpx, bpy, bpz] = mapPt(bx, -62, bz);
        pushSeg(mpx, mpy, mpz, bpx, bpy, bpz);
      }
    }
  } else if (ctx.act === "evolution" && Math.round(ctx.evolutionPhase) === 4) {
    // v1.2 radiant core tethers to 6 orbiting fleet satellites
    const evoX = ctx.aspect >= 1.15 ? 98 : 0;
    for (const sat of FLEET_SATELLITES) {
      const a = sat.angle + ctx.time * 0.16;
      pushSeg(evoX, 0, 0, evoX + Math.cos(a) * sat.r, sat.y, Math.sin(a) * sat.r);
    }
  } else {
    // Hero, Inside, Cooling, Finale: graceful tilted orbital meridian arcs
    const shiftX = ctx.act === "hero" ? desktopShift : 0;
    const radius = ctx.act === "inside" || ctx.act === "cooling" ? 170 : 126;
    const ringSegs = 48;
    for (let ring = 0; ring < 3; ring += 1) {
      const tiltX = ring === 0 ? 0.42 : ring === 1 ? -0.62 : 1.08;
      const spinY = ring * 1.05 + ctx.time * (0.05 + ring * 0.018);
      for (let s = 0; s < ringSegs; s += 1) {
        const a0 = (s / ringSegs) * TAU;
        const a1 = ((s + 1) / ringSegs) * TAU;
        let [x0, y0, z0] = rotateX(Math.cos(a0) * radius, 0, Math.sin(a0) * radius, tiltX);
        [x0, y0, z0] = rotateY(x0, y0, z0, spinY);
        let [x1, y1, z1] = rotateX(Math.cos(a1) * radius, 0, Math.sin(a1) * radius, tiltX);
        [x1, y1, z1] = rotateY(x1, y1, z1, spinY);
        pushSeg(shiftX + x0, y0, z0, shiftX + x1, y1, z1);
      }
    }
  }

  // Zero out unused tail segments cleanly so stale lines never linger
  while (cursor < positions.length) {
    positions[cursor] = 0;
    cursor += 1;
  }
}
