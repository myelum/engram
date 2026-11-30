/** The heat dial: one ring per memory, coloured by its heat on the given day. */

import {
  computeHeatAtDayFloat,
  HEAT_FLOOR,
  SAMPLE_MEMORIES,
  type SampleMemory,
} from "../../lib/heat-model.ts";
import { seededRandom } from "../../lib/seed.ts";
import { createFormation, type Formation, INK, place } from "../formation.ts";

const KIND_ORDER = { invariant: 0, decision: 1, finding: 2, blocker: 3, file: 4 } as const;

/** Pins innermost, then slower-cooling kinds before faster ones. */
export const DIAL_MEMORIES: readonly SampleMemory[] = [...SAMPLE_MEMORIES].sort(
  (a, b) =>
    Number(b.pinned) - Number(a.pinned) ||
    KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
    a.id.localeCompare(b.id),
);

export function ringRadius(index: number): number {
  return 0.42 + index * 0.235;
}

export function dialFormation(count: number, day: number): Formation {
  const random = seededRandom("dial");
  const formation = createFormation(count);
  const share = Math.floor(count / DIAL_MEMORIES.length);
  DIAL_MEMORIES.forEach((memory, ring) => {
    const heat = computeHeatAtDayFloat(memory, day);
    const warm = (heat / 1000) ** 0.85;
    const gone = heat < HEAT_FLOOR && !memory.pinned;
    for (let j = 0; j < share; j += 1) {
      const turn = (j * 0.6180339887498949) % 1;
      const theta = turn * Math.PI * 2;
      const across = (random() - 0.5) * (memory.pinned ? 0.09 : 0.05 + warm * 0.09);
      const radius = ringRadius(ring) + across;
      const dash = Math.floor(turn * 48) % 2 === 0;
      const alpha = gone ? (dash ? 0.62 : 0) : 0.55 + warm * 0.42;
      place(formation, ring * share + j, {
        x: Math.cos(theta) * radius,
        y: Math.sin(theta) * radius,
        z: (random() - 0.5) * 0.04 + warm * 0.08,
        spin: (ring % 2 === 0 ? 1 : -1) * (0.015 + ring * 0.004),
        heat: gone ? 0 : warm,
        ink: INK.heat,
        alpha,
        size: memory.pinned ? 2.4 : 1.9 + warm * 0.6,
      });
    }
  });
  return formation;
}
