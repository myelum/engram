/** A syntax tree. When a byte changes, one subtree no longer matches and breaks away. */

import { type Random, seededRandom } from "../../lib/seed.ts";
import { createFormation, type Formation, INK, place } from "../formation.ts";

type Node = {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly depth: number;
  readonly parent: number;
  readonly branch: number;
};

const FAN = [3, 3, 2] as const;
const WIDTH = 3.9;

function grow(random: Random): Node[] {
  const nodes: Node[] = [{ x: 0, y: 1.6, z: 0, depth: 0, parent: -1, branch: -1 }];
  const add = (parent: number, depth: number, from: number, to: number, branch: number): void => {
    const fan = FAN[depth];
    if (fan === undefined) return;
    for (let i = 0; i < fan; i += 1) {
      const lo = from + ((to - from) * i) / fan;
      const hi = from + ((to - from) * (i + 1)) / fan;
      const own = branch < 0 ? i : branch;
      nodes.push({
        x: (lo + hi) / 2 + (random() - 0.5) * 0.08,
        y: 1.6 - (depth + 1) * 1.05 + (random() - 0.5) * 0.22,
        z: (random() - 0.5) * 0.9,
        depth: depth + 1,
        parent,
        branch: own,
      });
      add(nodes.length - 1, depth + 1, lo, hi, own);
    }
  };
  add(0, 0, -WIDTH / 2, WIDTH / 2, -1);
  return nodes;
}

export function treeFormation(count: number, edited: boolean): Formation {
  const random = seededRandom("syntax-tree");
  const nodes = grow(random);
  const formation = createFormation(count);
  for (let i = 0; i < count; i += 1) {
    const node = nodes[1 + (i % (nodes.length - 1))] ?? nodes[0];
    const parent = nodes[node?.parent ?? 0] ?? nodes[0];
    if (!node || !parent) continue;
    const broken = edited && node.branch === 1;
    const onNode = random() < 0.42;
    const t = onNode ? 1 : random();
    const bend = t * t * (3 - 2 * t);
    const cluster = onNode ? 0.13 - node.depth * 0.024 : 0.008;
    const theta = random() * Math.PI * 2;
    const radius = random() ** 0.5 * cluster;
    const heat = 1 - node.depth * 0.27;
    place(formation, i, {
      x: parent.x + (node.x - parent.x) * bend + Math.cos(theta) * radius + (broken ? 0.22 : 0),
      y: parent.y + (node.y - parent.y) * t + Math.sin(theta) * radius - (broken ? 0.16 : 0),
      z: parent.z + (node.z - parent.z) * t + (random() - 0.5) * cluster,
      heat,
      ink: broken ? INK.fail : INK.heat,
      alpha: onNode ? 0.8 : 0.5,
      size: onNode ? 1.7 : 1.25,
    });
  }
  return formation;
}
