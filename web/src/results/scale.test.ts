import { describe, expect, it } from "bun:test";
import {
  arrivalDelay,
  binOf,
  jitter,
  linearScale,
  linearTicks,
  logScale,
  logTicks,
  median,
  placeLabel,
} from "./scale.ts";

describe("scales", () => {
  it("puts each decade an equal distance apart on a log scale, and inverts", () => {
    const x = logScale(1_000, 100_000, 0, 200);
    expect(x(1_000)).toBe(0);
    expect(x(10_000)).toBeCloseTo(100, 9);
    expect(x(100_000)).toBeCloseTo(200, 9);
    expect(x.invert(150)).toBeCloseTo(10 ** 4.5, 6);
  });

  it("maps a linear domain with zero inside it", () => {
    const x = linearScale(-50, 250, 0, 300);
    expect(x(0)).toBe(50);
    expect(x(250)).toBe(300);
    expect(x.invert(150)).toBeCloseTo(100, 9);
  });
});

describe("ticks", () => {
  it("uses 1, 2, 5 steps when they fit, and thins them when they do not", () => {
    expect(logTicks(2_889, 563_115, 12)).toEqual([5e3, 1e4, 2e4, 5e4, 1e5, 2e5, 5e5]);
    expect(logTicks(2_889, 563_115, 5)).toEqual([3e3, 1e4, 3e4, 1e5, 3e5]);
    expect(logTicks(2_889, 563_115, 3)).toEqual([1e4, 1e5]);
  });

  it("never returns a tick outside the domain", () => {
    for (const tick of logTicks(37_489, 1_096_648, 4)) {
      expect(tick).toBeGreaterThanOrEqual(37_489);
      expect(tick).toBeLessThanOrEqual(1_096_648);
    }
  });

  it("steps linear ticks by a round amount and includes zero", () => {
    expect(linearTicks(-50, 220, 5)).toEqual([-50, 0, 50, 100, 150, 200]);
    expect(linearTicks(0, 100, 2)).toEqual([0, 50, 100]);
  });
});

describe("jitter", () => {
  it("is the same for the same seed and stays inside its amplitude", () => {
    expect(jitter("glm/resume/scratch/3", 8)).toBe(jitter("glm/resume/scratch/3", 8));
    const spread = Array.from({ length: 200 }, (_, i) => jitter(`run-${i}`, 8));
    for (const y of spread) expect(Math.abs(y)).toBeLessThanOrEqual(8);
    expect(new Set(spread.map((y) => y.toFixed(3))).size).toBeGreaterThan(150);
    expect(Math.min(...spread)).toBeLessThan(-6);
    expect(Math.max(...spread)).toBeGreaterThan(6);
  });
});

describe("median placement", () => {
  it("takes the middle value, or the mean of the middle two", () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeNaN();
  });

  it("centres a label on its tick, but keeps it inside the plot", () => {
    expect(placeLabel(100, 40, 0, 300)).toBe(80);
    expect(placeLabel(5, 40, 0, 300)).toBe(0);
    expect(placeLabel(295, 40, 0, 300)).toBe(260);
  });
});

describe("colour bins and arrival", () => {
  it("bins a token change symmetrically around a neutral band", () => {
    expect([-60, -44, -20, -9, 0, 9, 12, 44, 60].map(binOf)).toEqual([
      -3, -2, -1, -0, 0, 0, 1, 2, 3,
    ]);
  });

  it("lands marks left to right within the spread", () => {
    expect(arrivalDelay(10, 10, 200, 400)).toBe(0);
    expect(arrivalDelay(110, 10, 200, 400)).toBe(200);
    expect(arrivalDelay(500, 10, 200, 400)).toBe(400);
  });
});
