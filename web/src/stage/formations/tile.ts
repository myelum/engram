/** The boot packet as a 64 × 64 tile: one cell per token, coloured by the part that fills it. */

import { type PacketPart, packTile, TILE_SIDE, TILE_TOKENS } from "../../lib/tiles.ts";
import { createFormation, type Formation, INK, place } from "../formation.ts";

export const TILE_WORLD = 3.5;

export function tileFormation(count: number, parts: readonly PacketPart[]): Formation {
  const formation = createFormation(count);
  const cells = packTile(parts);
  const step = TILE_WORLD / TILE_SIDE;
  for (let i = 0; i < count; i += 1) {
    const cell = i % TILE_TOKENS;
    const depth = Math.floor(i / TILE_TOKENS);
    const column = cell % TILE_SIDE;
    const row = Math.floor(cell / TILE_SIDE);
    const part = parts[cells[cell] ?? -1];
    const front = depth === 0;
    const filled = part ? (front ? 0.92 : 0.16) : front ? 0.13 : 0;
    place(formation, i, {
      x: (column - (TILE_SIDE - 1) / 2) * step,
      y: ((TILE_SIDE - 1) / 2 - row) * step,
      z: -depth * 0.035,
      heat: part ? Math.max(0, part.heat) : 0,
      ink: part && part.heat >= 0 ? INK.heat : INK.ink,
      alpha: filled,
      size: front ? 6.2 : 3.4,
    });
  }
  return formation;
}
