/** The amnesia tiles: up to 121 squares of 4,096 dots, each drawn by one quad. */

import {
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  PlaneGeometry,
  ShaderMaterial,
  Vector3,
  Vector4,
} from "three";
import type { Palette } from "./palette.ts";
import { TILE_FRAGMENT, TILE_VERTEX } from "./shaders.ts";

/** Odd on both axes, so one tile sits dead centre. */
const SIDE = 11;
export const TILE_PITCH = 1.14;

/** Grid slots ordered from the centre outward, so tiles appear as a growing block. */
function slots(): readonly (readonly [number, number])[] {
  const half = (SIDE - 1) / 2;
  const all = Array.from({ length: SIDE * SIDE }, (_, i): [number, number] => [
    (i % SIDE) - half,
    Math.floor(i / SIDE) - half,
  ]);
  const ring = ([x, y]: [number, number]) => Math.max(Math.abs(x), Math.abs(y));
  const walk = ([x, y]: [number, number]) => Math.abs(x) + Math.abs(y);
  all.sort(
    (a, b) =>
      ring(a) - ring(b) || walk(a) - walk(b) || Math.abs(a[1]) - Math.abs(b[1]) || a[0] - b[0],
  );
  return all.map(([x, y]) => [x * TILE_PITCH, y * TILE_PITCH]);
}

export type TileField = ReturnType<typeof createTileField>;

export function createTileField() {
  const uniforms = {
    uCount: { value: 0 },
    uOpacity: { value: 0 },
    uFocus: { value: 0 },
    uColor: { value: new Vector3() },
    uHot: { value: new Vector3() },
    uEdge: { value: new Vector4(-2, -1, -2, -1) },
  };
  const geometry = new PlaneGeometry(1, 1);
  const order = new Float32Array(SIDE * SIDE).map((_, i) => i);
  geometry.setAttribute("aOrder", new InstancedBufferAttribute(order, 1));
  const material = new ShaderMaterial({
    uniforms,
    vertexShader: TILE_VERTEX,
    fragmentShader: TILE_FRAGMENT,
    transparent: true,
    depthWrite: false,
    depthTest: false,
  });
  const mesh = new InstancedMesh(geometry, material, SIDE * SIDE);
  const matrix = new Matrix4();
  slots().forEach(([x, y], i) => {
    mesh.setMatrixAt(i, matrix.makeTranslation(x, y, 0));
  });
  mesh.frustumCulled = false;

  return {
    mesh,
    uniforms,
    setPalette(palette: Palette): void {
      uniforms.uColor.value.set(...(palette.ramp[1] ?? palette.ink));
      uniforms.uHot.value.set(...(palette.ramp[5] ?? palette.ink));
    },
    dispose(): void {
      geometry.dispose();
      material.dispose();
    },
  };
}
