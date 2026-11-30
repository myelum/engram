/** Loose formations: the dust of forgetting, and the quiet field behind the charts. */

import { seededRandom } from "../../lib/seed.ts";
import { createFormation, type Formation, INK, place } from "../formation.ts";

export function dustFormation(count: number): Formation {
  const random = seededRandom("dust");
  const formation = createFormation(count);
  for (let i = 0; i < count; i += 1) {
    const theta = random() * Math.PI * 2;
    const phi = Math.acos(2 * random() - 1);
    const radius = 2.2 + random() ** 0.6 * 11;
    const warm = random() < 0.05;
    place(formation, i, {
      x: radius * Math.sin(phi) * Math.cos(theta) * 1.4,
      y: radius * Math.sin(phi) * Math.sin(theta),
      z: radius * Math.cos(phi) * 0.7 - 3,
      spin: (random() - 0.5) * 0.04,
      heat: warm ? 0.8 : 0.1 + random() * 0.2,
      ink: warm || random() < 0.5 ? INK.heat : INK.ink,
      alpha: warm ? 0.5 : 0.12 + random() * 0.18,
      size: 1 + random() * 1.8,
    });
  }
  return formation;
}

export function fieldFormation(count: number): Formation {
  const random = seededRandom("field");
  const formation = createFormation(count);
  for (let i = 0; i < count; i += 1) {
    const lit = i % 7 === 0;
    place(formation, i, {
      x: (random() - 0.5) * 30,
      y: (random() - 0.5) * 18,
      z: -2 - random() * 10,
      heat: 0.05 + random() * 0.35,
      ink: INK.heat,
      alpha: lit ? 0.22 : 0,
      size: 1 + random() * 1.4,
    });
  }
  return formation;
}
