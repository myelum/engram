/** The crisp line work of a figure, drawn over its particles and engraved on first load. */

import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Group,
  LineBasicMaterial,
  LineSegments,
  NormalBlending,
} from "three";
import { type Figure, type Layer, layerPoint, type Point3, segmentsFor } from "../lib/guilloche.ts";
import type { Palette } from "./palette.ts";

const TAU = Math.PI * 2;

function strandGeometry(layer: Layer, radius: number): BufferGeometry {
  const segments = segmentsFor(layer);
  const positions = new Float32Array(layer.strands * segments * 6);
  const a: Point3 = [0, 0, 0];
  const b: Point3 = [0, 0, 0];
  let offset = 0;
  for (let k = 0; k < segments; k += 1) {
    for (let strand = 0; strand < layer.strands; strand += 1) {
      layerPoint(layer, strand, (k / segments) * TAU, a);
      layerPoint(layer, strand, ((k + 1) / segments) * TAU, b);
      positions.set(
        [...a, ...b].map((v) => v * radius),
        offset,
      );
      offset += 6;
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  return geometry;
}

export type Engraving = ReturnType<typeof createEngraving>;

export function createEngraving(figure: Figure, radius: number) {
  const group = new Group();
  const lines = figure.layers.map((layer) => {
    const material = new LineBasicMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: false,
    });
    const line = new LineSegments(strandGeometry(layer, radius), material);
    line.frustumCulled = false;
    group.add(line);
    return { line, material, layer };
  });
  let base = 0.3;
  // Strands start one after another; past ten layers they start closer, so all of them finish.
  const stagger = 0.07 * Math.min(1, 9 / (lines.length - 1));

  return {
    group,
    setPalette(palette: Palette): void {
      base = palette.dark ? 0.26 : 0.34;
      for (const { material, layer } of lines) {
        const x = layer.heat * 5;
        const i = Math.min(4, Math.floor(x));
        const low = palette.ramp[i] ?? palette.ink;
        const high = palette.ramp[i + 1] ?? palette.ink;
        const t = x - i;
        material.color.setRGB(
          low[0] + (high[0] - low[0]) * t,
          low[1] + (high[1] - low[1]) * t,
          low[2] + (high[2] - low[2]) * t,
          "srgb",
        );
        material.blending = palette.dark ? AdditiveBlending : NormalBlending;
        material.needsUpdate = true;
      }
    },
    /** `drawn` engraves the strands from 0 to 1; `weight` fades the whole figure. */
    update(time: number, weight: number, drawn: number): void {
      group.visible = weight > 0.01;
      if (!group.visible) return;
      lines.forEach(({ line, material, layer }, index) => {
        line.rotation.z = layer.spin * time;
        material.opacity = base * weight;
        const total = line.geometry.getAttribute("position").count;
        const own = Math.min(1, Math.max(0, drawn * 1.7 - index * stagger));
        line.geometry.setDrawRange(0, Math.floor((total * own) / 2) * 2);
      });
    },
    dispose(): void {
      for (const { line, material } of lines) {
        line.geometry.dispose();
        material.dispose();
      }
    },
  };
}
