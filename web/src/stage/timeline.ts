/** What the stage shows right now: eased scroll position and the particle formations bound to it. */

import { sceneProgress } from "../lib/progress.ts";
import type { Cloud } from "./cloud.ts";
import type { Formation } from "./formation.ts";
import { SCENES } from "./scenes.ts";
import { type SceneId, type StageParams, stageStore } from "./store.ts";

export type Moment = {
  readonly ids: readonly SceneId[];
  /** Eased scroll progress through each section. */
  readonly locals: readonly number[];
  /** Eased scene index; the fraction is the blend toward the next scene. */
  readonly position: number;
  readonly id: SceneId;
  readonly next: SceneId;
  readonly index: number;
  readonly mix: number;
};

export function createTimeline() {
  let position = -1;
  let locals: number[] = [];

  return {
    /** Eases toward the page's scroll position; under reduced motion it snaps. */
    advance(dt: number, reduced: boolean): Moment | null {
      const sections = [...document.querySelectorAll<HTMLElement>("[data-scene]")];
      if (sections.length === 0) return null;
      const ids = sections.map((section) => section.dataset.scene as SceneId);
      const boxes = sections.map((section) => section.getBoundingClientRect());
      const progress = sceneProgress(boxes, window.innerHeight);
      const target = progress.index + progress.mix;
      const goal = reduced ? Math.round(target) : target;
      const ease = reduced ? 1 : 1 - Math.exp(-dt * 7);
      if (position < 0) position = goal;
      // A jump across the page lands next to the target instead of flying through every scene.
      if (Math.abs(goal - position) > 1.25) position = goal - Math.sign(goal - position);
      position += (goal - position) * ease;
      locals = progress.locals.map((value, i) => {
        const current = locals[i] ?? value;
        return current + (value - current) * ease;
      });
      const settled = Math.abs(position - Math.round(position)) < 0.002;
      const index = settled ? Math.round(position) : Math.floor(position);
      const id = ids[index] ?? "top";
      const mix = settled ? 0 : position - index;
      return { ids, locals, position, id, next: ids[index + 1] ?? id, index, mix };
    },
  };
}

type Tween = { id: SceneId; from: Formation; to: Formation; t: number };

export function createChoreography(cloud: Cloud, narrow: () => boolean) {
  const cache = new Map<SceneId, Formation>();
  let tween: Tween | null = null;
  let held: SceneId | null = null;

  const formationFor = (id: SceneId): Formation => {
    let formation = cache.get(id);
    if (!formation) {
      formation = SCENES[id].build({
        count: cloud.count,
        params: stageStore.get(),
        narrow: narrow(),
        aspect: window.innerWidth / window.innerHeight,
      });
      cache.set(id, formation);
    }
    return formation;
  };

  return {
    bind(moment: Moment, dt: number): void {
      held = moment.mix === 0 ? moment.id : null;
      if (tween && held === tween.id) {
        tween.t = Math.min(1, tween.t + dt / 1.1);
        cloud.bind(tween.from, tween.to, tween.t);
        if (tween.t >= 1) tween = null;
        return;
      }
      tween = null;
      const to = moment.mix === 0 ? moment.id : moment.next;
      cloud.bind(formationFor(moment.id), formationFor(to), moment.mix);
    },
    /** Forgets formations a change made stale, and flies the one on screen to its new shape. */
    invalidate(changed: readonly (keyof StageParams)[], reduced: boolean): void {
      for (const id of Object.keys(SCENES) as SceneId[]) {
        if (!SCENES[id].watches.some((key) => changed.includes(key))) continue;
        const old = cache.get(id);
        cache.delete(id);
        if (old && held === id && SCENES[id].tween && !reduced) {
          const from = tween?.id === id ? tween.to : old;
          tween = { id, from, to: formationFor(id), t: 0 };
        }
      }
    },
    forget(id: SceneId): void {
      cache.delete(id);
    },
  };
}
