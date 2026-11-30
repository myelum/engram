/**
 * A story and its lease. Steps: 0 agent A holds fence 81; 1 A dies and goes cold;
 * 2 agent B holds fence 94; 3 A returns late and is turned away.
 */

import { type Random, seededRandom } from "../../lib/seed.ts";
import { createFormation, type Formation, INK, type Particle, place } from "../formation.ts";

const RING = 1.45;
const OUTER = 2.15;

type Agent = {
  readonly angle: number;
  readonly radius: number;
  readonly look: "held" | "cold" | "refused" | "absent";
};

const STEPS: readonly (readonly [Agent, Agent])[] = [
  [
    { angle: 0.5, radius: RING, look: "held" },
    { angle: 3.7, radius: 3.6, look: "absent" },
  ],
  [
    { angle: 0.5, radius: OUTER, look: "cold" },
    { angle: 3.7, radius: 3.1, look: "absent" },
  ],
  [
    { angle: 0.5, radius: 2.65, look: "cold" },
    { angle: 3.6, radius: RING, look: "held" },
  ],
  [
    { angle: 1.1, radius: OUTER - 0.12, look: "refused" },
    { angle: 3.6, radius: RING, look: "held" },
  ],
];

function comet(random: Random, agent: Agent): Particle {
  const tail = random() ** 2.2;
  const angle = agent.angle - tail * 1.5;
  const spread = (1 - tail) * 0.16 + 0.015;
  const radius = agent.radius + (random() - 0.5) * spread;
  const alpha = { held: 0.95, cold: 0.32, refused: 0.9, absent: 0 }[agent.look];
  return {
    x: Math.cos(angle) * radius,
    y: Math.sin(angle) * radius,
    z: (random() - 0.5) * spread,
    heat: agent.look === "held" ? 1 - tail * 0.35 : 0.02,
    ink: agent.look === "refused" ? INK.fail : INK.heat,
    alpha: alpha * (1 - tail * 0.8),
    size: 2.4 - tail * 1.4,
  };
}

function structure(random: Random, i: number, count: number): Particle {
  const share = i / count;
  const theta = random() * Math.PI * 2;
  if (share < 0.45) {
    const phi = Math.acos(2 * random() - 1);
    const radius = 0.46 * (0.7 + random() ** 3 * 0.3);
    return {
      x: radius * Math.sin(phi) * Math.cos(theta),
      y: radius * Math.sin(phi) * Math.sin(theta),
      z: radius * Math.cos(phi),
      spin: 0.18,
      heat: 0.55 + random() * 0.2,
      alpha: 0.55,
    };
  }
  const outer = share > 0.82;
  const radius = (outer ? OUTER : RING) + (random() - 0.5) * 0.025;
  return {
    x: Math.cos(theta) * radius,
    y: Math.sin(theta) * radius,
    z: 0,
    heat: 0.2,
    ink: INK.ink,
    alpha: outer ? (Math.floor((theta * 48) / Math.PI) % 2 === 0 ? 0.3 : 0) : 0.28,
    size: 1.3,
  };
}

export function orbitFormation(count: number, step: number): Formation {
  const random = seededRandom("orbit");
  const formation = createFormation(count);
  const agents = STEPS[Math.max(0, Math.min(STEPS.length - 1, step))] ?? STEPS[0];
  const fixed = Math.floor(count * 0.62);
  for (let i = 0; i < count; i += 1) {
    if (i < fixed) place(formation, i, structure(random, i, fixed));
    else if (agents) place(formation, i, comet(random, agents[(i - fixed) % 2 === 0 ? 0 : 1]));
  }
  return formation;
}
