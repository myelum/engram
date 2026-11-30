/** Reads the 3D colours from the CSS theme tokens, so the stage follows the page theme. */

import { oklchToRgb, type Rgb } from "../lib/color.ts";

export type Palette = {
  readonly ramp: readonly Rgb[];
  readonly ink: Rgb;
  readonly fail: Rgb;
  readonly ok: Rgb;
  readonly dark: boolean;
};

export function readPalette(): Palette {
  const styles = getComputedStyle(document.documentElement);
  const token = (name: string): Rgb => oklchToRgb(styles.getPropertyValue(name));
  const ink = token("--ink-3d");
  return {
    ramp: [0, 1, 2, 3, 4, 5].map((i) => token(`--heat-${i}`)),
    ink,
    fail: token("--fail"),
    ok: token("--ok"),
    dark: ink[0] + ink[1] + ink[2] > 1.5,
  };
}
