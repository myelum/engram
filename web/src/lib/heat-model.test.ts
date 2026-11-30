/** Unit tests for the half-life cooling model and the 4,096-token boot packet ranking. */

import { describe, expect, it } from "bun:test";
import {
  BOOT_BUDGET_TOKENS,
  buildBootPacket,
  computeHeatAtDay,
  computeHeatAtDayFloat,
  HEAT_FLOOR,
  heatCssColor,
  SAMPLE_MEMORIES,
} from "./heat-model.ts";

describe("heat-model deterministic cooling & boot packing", () => {
  it("keeps pinned invariants permanently molten at heat 1000", () => {
    const pinned = SAMPLE_MEMORIES.find((m) => m.pinned);
    expect(pinned).toBeDefined();
    if (!pinned) return;
    expect(computeHeatAtDay(pinned, 0)).toBe(1000);
    expect(computeHeatAtDay(pinned, 30)).toBe(1000);
    expect(computeHeatAtDay(pinned, 60)).toBe(1000);
    expect(computeHeatAtDayFloat(pinned, 27.4)).toBe(1000);
  });

  it("halves unpinned heat after exactly one half-life on both integer and continuous curves", () => {
    const blocker = {
      id: "T-BLK",
      kind: "blocker" as const,
      initialAgeDays: 0,
      pinned: false,
      tokens: 80,
      text: "Blocker fixture",
      evidence: "tests/a.rs",
    };
    expect(computeHeatAtDay(blocker, 0)).toBe(1000);
    expect(computeHeatAtDay(blocker, 7)).toBe(500);
    expect(computeHeatAtDay(blocker, 14)).toBe(250);
    expect(computeHeatAtDayFloat(blocker, 7)).toBeCloseTo(500, 6);
    expect(computeHeatAtDayFloat(blocker, 14)).toBeCloseTo(250, 6);
    expect(computeHeatAtDayFloat(blocker, 3.5)).toBeGreaterThan(computeHeatAtDayFloat(blocker, 4));
  });

  it("evicts fast-cooling file pointers below floor=32 while keeping pins & warm decisions", () => {
    const day0 = buildBootPacket(SAMPLE_MEMORIES, 0);
    expect(day0.cooled.length).toBe(0);
    expect(day0.sent.length).toBe(SAMPLE_MEMORIES.length);
    expect(day0.usedTokens).toBeLessThanOrEqual(BOOT_BUDGET_TOKENS);

    const day14 = buildBootPacket(SAMPLE_MEMORIES, 14);
    expect(day14.cooled.some((m) => m.id === "PTR-07")).toBe(true);
    expect(day14.sent.slice(0, 2).every((m) => m.pinned && m.heat === 1000)).toBe(true);

    const day60 = buildBootPacket(SAMPLE_MEMORIES, 60);
    expect(day60.cooled.length).toBeGreaterThanOrEqual(3);
    expect(day60.sent.every((m) => m.pinned || m.heat >= HEAT_FLOOR)).toBe(true);
    expect(day60.cooled.every((m) => !m.pinned && m.heat < HEAT_FLOOR)).toBe(true);
  });

  it("produces valid ramp colours", () => {
    expect(heatCssColor(1000)).toBe("var(--heat-5)");
    expect(heatCssColor(0)).toBe("var(--heat-0)");
    expect(heatCssColor(500)).toContain("color-mix(in oklch");
  });
});
