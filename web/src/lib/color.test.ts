/** CSS colour tokens must reach the shaders unchanged. */

import { describe, expect, it } from "bun:test";
import { oklchToRgb } from "./color.ts";

describe("oklchToRgb", () => {
  it("maps the ends of the lightness axis", () => {
    for (const channel of oklchToRgb("oklch(0 0 0)")) expect(channel).toBeCloseTo(0, 3);
    for (const channel of oklchToRgb("oklch(100% 0 0)")) expect(channel).toBeCloseTo(1, 3);
  });

  it("matches a known sRGB red", () => {
    const [r, g, b] = oklchToRgb("oklch(0.6279 0.2577 29.23)");
    expect(r).toBeCloseTo(1, 2);
    expect(g).toBeCloseTo(0, 1);
    expect(b).toBeCloseTo(0, 1);
  });

  it("falls back to grey for anything else", () => {
    expect(oklchToRgb("#fff")).toEqual([0.5, 0.5, 0.5]);
  });
});
