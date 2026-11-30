/** Everything drawn besides the particle cloud: the engraved line work and the token tiles. */

import type { PerspectiveCamera, Scene, Vector3 } from "three";
import { type Figure, figureFromSeed } from "../lib/guilloche.ts";
import { amnesiaTiles, ramp, smooth } from "../lib/progress.ts";
import { createEngraving, type Engraving } from "./engraving.ts";
import {
  LEDGER_PLATES,
  releaseCenters,
  releaseFigures,
  releaseRadius,
} from "./formations/plates.ts";
import type { Palette } from "./palette.ts";
import { FIGURE_RADIUS } from "./scenes.ts";
import { type SceneId, stageStore } from "./store.ts";
import { createTileField } from "./tile-field.ts";
import type { Moment } from "./timeline.ts";

type LineScene = "top" | "ledger" | "engrave" | "releases" | "start";
type LineSet = { readonly scene: LineScene; items: Engraving[] };

export type Dressing = {
  readonly moment: Moment;
  readonly camera: PerspectiveCamera;
  readonly fog: Vector3;
  readonly clock: number;
  /** Load animation, 0 to 1. */
  readonly reveal: number;
};

type Centre = readonly [number, number, number];

function engraveAt(figure: Figure, radius: number, [x, y, z]: Centre): Engraving {
  const engraving = createEngraving(figure, radius);
  engraving.group.position.set(x, y, z);
  return engraving;
}

function single(seed: string): Engraving[] {
  return [engraveAt(figureFromSeed(seed), FIGURE_RADIUS, [0, 0, 0])];
}

/** Puts release line work, engraved at radius 1, where the window's particles are. */
function placeReleaseLines(items: readonly Engraving[]): void {
  const centres = releaseCenters(window.innerWidth / window.innerHeight);
  const radius = releaseRadius(centres);
  items.forEach(({ group }, i) => {
    const [x, y, z] = centres[i] ?? [0, 0, 0];
    group.position.set(x, y, z);
    group.scale.setScalar(radius);
  });
}

function releaseLines(): Engraving[] {
  if (window.innerWidth < 900) return [];
  const items = releaseFigures().map((figure) => createEngraving(figure, 1));
  placeReleaseLines(items);
  return items;
}

/** After a resize: move the release lines, or build or drop them across the stacked layout. */
function fitReleaseLines(set: LineSet, narrow: boolean, build: (set: LineSet) => void): void {
  if (narrow === set.items.length > 0) build(set);
  else if (!narrow) placeReleaseLines(set.items);
}

/** Builds one scene's line work from the seeds the page holds now. */
const LINES: Record<LineScene, () => Engraving[]> = {
  top: () => single(stageStore.get().headSeed),
  ledger: () =>
    LEDGER_PLATES.map((centre, i) => {
      const seed = `${stageStore.get().headSeed}:${["A", "B", "C", "A"][i]}`;
      return engraveAt(figureFromSeed(seed), 1.75, centre);
    }),
  engrave: () => single(stageStore.get().engraveSeed),
  releases: releaseLines,
  start: () => single(stageStore.get().headSeed),
};

/** How strongly a scene's props show while the timeline sits near it. */
function presence(moment: Moment, scene: SceneId, falloff: number): number {
  const at = moment.ids.indexOf(scene);
  return at < 0 ? 0 : Math.max(0, 1 - Math.abs(moment.position - at) * falloff);
}

function dressLines(set: LineSet, { moment, camera, fog, clock, reveal }: Dressing): void {
  const weight = presence(moment, set.scene, 2.6) * smooth(ramp(reveal, 0.1, 0.7));
  for (const item of set.items) {
    const distance = camera.position.z - item.group.position.z;
    // A plate fades in from far off and dissolves just before the camera passes through it.
    const fade =
      set.scene === "ledger"
        ? (1 - 0.85 * smooth(ramp(distance, fog.x, fog.y - 2))) * smooth(ramp(distance, 1.4, 3.8))
        : 1;
    item.update(clock, weight * fade, set.scene === "top" ? reveal : 1);
  }
}

export function createProps(world: Scene) {
  const tiles = createTileField();
  let palette: Palette | null = null;
  const lines: LineSet[] = (Object.keys(LINES) as LineScene[]).map((scene) => ({
    scene,
    items: [],
  }));
  const drop = (set: LineSet): void => {
    for (const item of set.items) {
      world.remove(item.group);
      item.dispose();
    }
    set.items = [];
  };
  const build = (set: LineSet): void => {
    drop(set);
    set.items = LINES[set.scene]();
    for (const item of set.items) {
      world.add(item.group);
      if (palette) item.setPalette(palette);
    }
  };
  world.add(tiles.mesh);
  lines.forEach(build);

  return {
    setPalette(next: Palette): void {
      palette = next;
      tiles.setPalette(next);
      for (const set of lines) for (const item of set.items) item.setPalette(next);
    },
    /** Re-engraves the scenes whose figure comes from a seed that changed. */
    rebuild(scenes: readonly SceneId[]): void {
      for (const set of lines) if (scenes.includes(set.scene)) build(set);
    },
    /**
     * Follows a resize: refits the release lines and keeps the tiles out from under the copy,
     * left of centre on desktop and below it on phones.
     */
    layout(narrow: boolean, width: number, height: number): void {
      for (const set of lines) if (set.scene === "releases") fitReleaseLines(set, narrow, build);
      if (narrow) tiles.uniforms.uEdge.value.set(-2, -1, height * 0.42, height * 0.62);
      else tiles.uniforms.uEdge.value.set(width * 0.3, width * 0.46, -2, -1);
    },
    dress(dressing: Dressing): void {
      for (const set of lines) dressLines(set, dressing);
      const { moment } = dressing;
      const weight = presence(moment, "amnesia", 1.8);
      const local = moment.locals[moment.ids.indexOf("amnesia")] ?? 0;
      tiles.mesh.visible = weight > 0.01;
      tiles.uniforms.uOpacity.value = weight * (palette?.dark === false ? 1.35 : 0.9);
      tiles.uniforms.uCount.value = amnesiaTiles(local);
      tiles.uniforms.uFocus.value = smooth(ramp(local, 0.8, 0.9));
    },
    dispose(): void {
      lines.forEach(drop);
      tiles.dispose();
    },
  };
}
