/** Scroll maths: which scene shows, how the blend moves and how many tiles are on screen. */

import { describe, expect, it } from "bun:test";
import { amnesiaTiles, sceneProgress } from "./progress.ts";
import { packTile, TILE_TOKENS, tilesFor, usedTokens } from "./tiles.ts";

const page = (scrolled: number) =>
  [
    { top: 0 - scrolled, height: 1800 },
    { top: 1800 - scrolled, height: 900 },
  ] as const;

describe("sceneProgress", () => {
  it("holds the first scene until the next one enters", () => {
    expect(sceneProgress(page(0), 900)).toMatchObject({ index: 0, mix: 0 });
    expect(sceneProgress(page(450), 900).locals[0]).toBeCloseTo(0.5);
  });

  it("blends while the next scene arrives, then holds it", () => {
    const halfway = sceneProgress(page(1800 - 540), 900);
    expect(halfway.index).toBe(0);
    expect(halfway.mix).toBeCloseTo(0.5);
    expect(sceneProgress(page(1800), 900)).toMatchObject({ index: 1, mix: 0 });
  });
});

describe("token tiles", () => {
  it("grows from one square to the 440k-token run", () => {
    expect(amnesiaTiles(0)).toBe(1);
    expect(amnesiaTiles(0.4)).toBeCloseTo(11);
    expect(amnesiaTiles(1)).toBe(107);
  });

  it("counts whole squares and the remainder", () => {
    expect(tilesFor(171_395)).toEqual({ full: 41, rest: 171_395 - 41 * TILE_TOKENS });
    expect(tilesFor(-5)).toEqual({ full: 0, rest: 0 });
  });

  it("fills cells in order and never past the budget", () => {
    const parts = [
      { id: "a", label: "A", tokens: 100, heat: 1 },
      { id: "b", label: "B", tokens: 9000, heat: -1 },
    ];
    const cells = packTile(parts);
    expect(cells.length).toBe(TILE_TOKENS);
    expect([cells[0], cells[99], cells[100], cells[TILE_TOKENS - 1]]).toEqual([0, 0, 1, 1]);
    expect(usedTokens(parts)).toBe(9100);
  });
});
