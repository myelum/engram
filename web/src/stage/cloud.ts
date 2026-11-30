/** The particle cloud: two formations bound at once, blended in the vertex shader. */

import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  NormalBlending,
  Points,
  ShaderMaterial,
  Vector3,
} from "three";
import { seededRandom } from "../lib/seed.ts";
import type { Formation } from "./formation.ts";
import type { Palette } from "./palette.ts";
import { PARTICLE_FRAGMENT, PARTICLE_VERTEX } from "./shaders.ts";

function createUniforms() {
  return {
    uMix: { value: 0 },
    uTime: { value: 0 },
    uReveal: { value: 0 },
    uDpr: { value: 1 },
    uScale: { value: 1 },
    uDim: { value: 1 },
    uPointer: { value: new Vector3(99, 99, 0) },
    uFog: { value: new Vector3(16, 44, 0.55) },
    uRamp: { value: Array.from({ length: 6 }, () => new Vector3()) },
    uInk: { value: new Vector3() },
    uFail: { value: new Vector3() },
    uOk: { value: new Vector3() },
  };
}

export type Cloud = ReturnType<typeof createCloud>;

export function createCloud(count: number) {
  const geometry = new BufferGeometry();
  const attribute = (name: string, size: number): BufferAttribute => {
    const buffer = new BufferAttribute(new Float32Array(count * size), size);
    geometry.setAttribute(name, buffer);
    return buffer;
  };
  const slot = (end: "From" | "To") => ({
    pos: attribute(`a${end}`, 4),
    pivot: attribute(`o${end}`, 2),
    tint: attribute(`t${end}`, 3),
    size: attribute(`s${end}`, 1),
  });
  const from = slot("From");
  const to = slot("To");
  const seeds = attribute("aSeed", 1);
  attribute("position", 3);
  const random = seededRandom("cloud");
  for (let i = 0; i < count; i += 1) seeds.array[i] = random();

  const uniforms = createUniforms();
  const material = new ShaderMaterial({
    uniforms,
    vertexShader: PARTICLE_VERTEX,
    fragmentShader: PARTICLE_FRAGMENT,
    transparent: true,
    depthWrite: false,
    depthTest: false,
  });
  const points = new Points(geometry, material);
  points.frustumCulled = false;

  const bound: { from: Formation | null; to: Formation | null } = { from: null, to: null };
  const upload = (target: typeof from, formation: Formation): void => {
    for (const [buffer, data] of [
      [target.pos, formation.pos],
      [target.pivot, formation.pivot],
      [target.tint, formation.tint],
      [target.size, formation.size],
    ] as const) {
      (buffer.array as Float32Array).set(data);
      buffer.needsUpdate = true;
    }
  };

  return {
    points,
    uniforms,
    count,
    /** Binds the pair to blend. Uploads only what changed. */
    bind(a: Formation, b: Formation, mix: number): void {
      if (bound.from !== a) upload(from, a);
      if (bound.to !== b) upload(to, b);
      bound.from = a;
      bound.to = b;
      uniforms.uMix.value = mix;
    },
    setPalette(palette: Palette): void {
      palette.ramp.forEach((rgb, i) => {
        uniforms.uRamp.value[i]?.set(...rgb);
      });
      uniforms.uInk.value.set(...palette.ink);
      uniforms.uFail.value.set(...palette.fail);
      uniforms.uOk.value.set(...palette.ok);
      material.blending = palette.dark ? AdditiveBlending : NormalBlending;
      uniforms.uDim.value = palette.dark ? 1 : 0.92;
      material.needsUpdate = true;
    },
    dispose(): void {
      geometry.dispose();
      material.dispose();
    },
  };
}
