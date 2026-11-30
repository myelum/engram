/** The token tile: a 64 × 64 square of 4,096 dots, one default boot packet. */

export const TILE_SIDE = 64;
export const TILE_TOKENS = TILE_SIDE * TILE_SIDE;

/** Whole tiles plus the share of one more needed to draw `tokens`. */
export function tilesFor(tokens: number): { readonly full: number; readonly rest: number } {
  const safe = Math.max(0, Math.round(tokens));
  return { full: Math.floor(safe / TILE_TOKENS), rest: safe % TILE_TOKENS };
}

/** How many tiles, rounded, a token count fills. */
export function tileCount(tokens: number): number {
  return Math.round(Math.max(0, tokens) / TILE_TOKENS);
}

export type PacketPart = {
  readonly id: string;
  readonly label: string;
  readonly tokens: number;
  /** Position on the heat ramp, 0 cold to 1 hot; negative means plain ink. */
  readonly heat: number;
};

/** For each of the 4,096 cells, the index of the part that fills it, or -1 when empty. */
export function packTile(parts: readonly PacketPart[]): Int16Array {
  const cells = new Int16Array(TILE_TOKENS).fill(-1);
  let cursor = 0;
  parts.forEach((part, index) => {
    const end = Math.min(TILE_TOKENS, cursor + Math.max(0, part.tokens));
    cells.fill(index, cursor, end);
    cursor = end;
  });
  return cells;
}

export function usedTokens(parts: readonly PacketPart[]): number {
  return parts.reduce((sum, part) => sum + part.tokens, 0);
}
