/** Small DOM, canvas and number helpers shared by the page modules. */

export const TAU = Math.PI * 2;

/** The element with this id; throws when the page lacks it. */
export function byId<T extends Element = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing element #${id}`);
  return node as unknown as T;
}

/** Writes text only when it changes, so a live region does not repeat itself on a redraw. */
export function say(node: Element, words: string): void {
  if (node.textContent !== words) node.textContent = words;
}

/** Limits `v` to `lo`..`hi`. */
export const clamp = (v: number, lo = 0, hi = 1): number => Math.min(hi, Math.max(lo, v));
/** Cubic ease in and out of a 0..1 share. */
export const ease = (t: number): number => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
/** Cubic ease out of a 0..1 share. */
export const easeOut = (t: number): number => 1 - (1 - t) ** 3;

/** The reader's reduced-motion preference. */
export const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

/** The current value of a custom property on the root element. */
export const cssVar = (name: string): string =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** Sizes a canvas for the screen's pixel density and returns its context in CSS pixels. */
export function fit(
  canvas: HTMLCanvasElement,
  width: number,
  height = width,
): CanvasRenderingContext2D {
  const density = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(width * density);
  canvas.height = Math.round(height * density);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2d canvas is not available");
  ctx.setTransform(density, 0, 0, density, 0, 0);
  return ctx;
}
