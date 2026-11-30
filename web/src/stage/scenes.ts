/** What each scene shows: its camera pose along local scroll, and the formation it builds. */

import { ramp, smooth } from "../lib/progress.ts";
import type { Formation } from "./formation.ts";
import { dustFormation, fieldFormation } from "./formations/ambient.ts";
import { dialFormation } from "./formations/dial.ts";
import { figureFormation } from "./formations/figure.ts";
import { orbitFormation } from "./formations/orbit.ts";
import { ledgerFormation, releaseFormation } from "./formations/plates.ts";
import { tileFormation } from "./formations/tile.ts";
import { treeFormation } from "./formations/tree.ts";
import type { SceneId, StageParams } from "./store.ts";

export const FIGURE_RADIUS = 1.9;

type Vec3 = [number, number, number];

export type Pose = {
  readonly eye: Vec3;
  readonly look: Vec3;
  /** Where the subject sits, as a fraction of the screen right of and below centre. */
  readonly shift: readonly [number, number];
  /** Depth fade: near, far, strength. Keeps stacked plates from adding up to glare. */
  readonly fog?: readonly [number, number, number];
  /** Centre the subject on the page element marked `data-slot` with this name instead. */
  readonly slot?: SceneId;
};

export type BuildContext = {
  readonly count: number;
  readonly params: StageParams;
  readonly narrow: boolean;
  readonly aspect: number;
};

export type Scene = {
  readonly pose: (local: number, narrow: boolean, aspect: number) => Pose;
  readonly build: (context: BuildContext) => Formation;
  /** Parameters that make the formation stale. */
  readonly watches: readonly (keyof StageParams)[];
  /** Whether a change flies the particles there, or recolours them in place. */
  readonly tween: boolean;
  /** Scroll position the camera holds under reduced motion, where scrolling never moves it. */
  readonly rest?: number;
};

/** How much further back a squarer desktop window must stand. */
const fit = (aspect: number): number => Math.max(1, 1.52 / aspect);

/** Straight on. On narrow screens the subject sits above the text, `far` units away. */
function front(distance: number, narrow: boolean, side = 0.2, far = distance * 1.5): Pose {
  return {
    eye: [0, 0, narrow ? far : distance],
    look: [0, 0, 0],
    shift: narrow ? [0, -0.22] : [side, 0],
  };
}

/** One tile close up, then back until the whole block fits in the room beside the text. */
function amnesiaPose(local: number, narrow: boolean, aspect: number): Pose {
  const distance =
    local < 0.4
      ? 3.2 + 5.2 * smooth(ramp(local, 0.08, 0.36))
      : 8.4 + 12.6 * smooth(ramp(local, 0.44, 0.72)) - 1.2 * smooth(ramp(local, 0.8, 0.95));
  const fit = narrow ? Math.min(2.1, 0.92 / aspect) : Math.max(1, 1.55 / aspect);
  return {
    eye: [0, 0, distance * fit],
    look: [0, 0, 0],
    shift: narrow ? [0, -0.21] : [0.215, 0.01],
  };
}

/** Thin line drawings lose their weight when small; phones get larger points for them. */
function heavier(formation: Formation, narrow: boolean): Formation {
  if (narrow) {
    for (let i = 0; i < formation.size.length; i += 1)
      formation.size[i] = (formation.size[i] ?? 0) * 1.7;
  }
  return formation;
}

const figure = ({ count, params }: BuildContext) =>
  figureFormation(count, params.headSeed, FIGURE_RADIUS);

export const SCENES: Record<SceneId, Scene> = {
  top: {
    pose: (local, narrow, aspect) => {
      const away = 1 - smooth(local);
      const room = 1 + (fit(aspect) - 1) * away;
      const pose = front(
        (6.9 - smooth(local) * 4.8) * room,
        narrow,
        0.235 * away,
        13.5 - smooth(local) * 9.5,
      );
      return narrow ? pose : { ...pose, shift: [pose.shift[0], -0.035 * away] };
    },
    build: figure,
    watches: ["headSeed"],
    tween: true,
  },
  amnesia: {
    rest: 0.72,
    pose: amnesiaPose,
    build: ({ count }) => dustFormation(count),
    watches: [],
    tween: false,
  },
  ledger: {
    pose: (local, narrow) => {
      const z = 6.4 - 16 * smooth(ramp(local, 0.04, 0.86)) + (narrow ? 6 : 0);
      return {
        eye: [0, 0, z],
        look: [0, 0, z - 6],
        shift: narrow ? [0, -0.18] : [0.23, 0],
        fog: narrow ? [12, 21, 0.9] : [6.4, 15, 0.9],
      };
    },
    build: ({ count, params }) => ledgerFormation(count, params.headSeed),
    watches: ["headSeed"],
    tween: true,
  },
  engrave: {
    pose: (_, narrow, aspect) => front(6.4 * fit(aspect), narrow, 0.23, 14.5),
    build: ({ count, params }) => figureFormation(count, params.engraveSeed, FIGURE_RADIUS),
    watches: ["engraveSeed"],
    tween: true,
  },
  heat: {
    pose: (_, narrow, aspect) => {
      // The dial sits between two columns, so it gives way quickly as the window narrows.
      const room = Math.max(1, 1 + (1.6 - aspect) * 1.6);
      return {
        eye: narrow ? [0, -4.4, 12.6] : [0, -3.5 * room, 7.2 * room],
        look: [0, -0.15, 0],
        shift: narrow ? [0, -0.24] : [0.045, 0.02],
      };
    },
    build: ({ count, params }) => dialFormation(count, params.heatDay),
    watches: ["heatDay"],
    tween: false,
  },
  handoff: {
    pose: (_, narrow, aspect) =>
      front(6.7 * fit(aspect), narrow, 0.22 + (fit(aspect) - 1) * 0.22, 13.5),
    build: ({ count, params }) => tileFormation(count, params.packet),
    watches: ["packet"],
    tween: true,
  },
  trust: {
    pose: (_, narrow, aspect) => {
      const pose = front(6.8 * fit(aspect), narrow, 0.23, 14.2);
      return narrow ? { ...pose, shift: [0, -0.245] } : pose;
    },
    build: ({ count, params, narrow }) =>
      heavier(treeFormation(count, params.recallEdited), narrow),
    watches: ["recallEdited"],
    tween: true,
  },
  leases: {
    pose: (_, narrow, aspect) => ({
      eye: narrow ? [0, -3.8, 14] : [0, -2.6 * fit(aspect), 6.4 * fit(aspect)],
      look: [0, 0, 0],
      shift: narrow ? [0, -0.23] : [0.22, 0],
    }),
    build: ({ count, params, narrow }) => heavier(orbitFormation(count, params.leaseStep), narrow),
    watches: ["leaseStep"],
    tween: true,
  },
  evidence: {
    pose: () => ({ eye: [0, 0, 8], look: [0, 0, 0], shift: [0, 0] }),
    build: ({ count }) => fieldFormation(count),
    watches: [],
    tween: false,
  },
  releases: {
    pose: (_, narrow) => ({
      eye: [0, 0, narrow ? 13.5 : 12.4],
      look: [0, 0, 0],
      shift: [0, narrow ? -0.04 : 0],
      ...(narrow ? {} : { slot: "releases" as const }),
    }),
    build: ({ count, narrow, aspect }) =>
      narrow ? fieldFormation(count) : releaseFormation(count, aspect),
    watches: [],
    tween: false,
  },
  start: {
    pose: (_, narrow, aspect) => front(6.2 * fit(aspect), narrow, 0.23),
    build: figure,
    watches: ["headSeed"],
    tween: true,
  },
};
