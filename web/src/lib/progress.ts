/** Pure scroll maths: which scene the stage shows, how far into it, and the blend to the next. */

export type SectionBox = {
  readonly top: number;
  readonly height: number;
};

export type SceneProgress = {
  /** Index of the scene being left or held. */
  readonly index: number;
  /** Blend toward `index + 1`, from 0 to 1. */
  readonly mix: number;
  /** Scroll progress through each section, 0..1. */
  readonly locals: readonly number[];
};

export function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export function smooth(value: number): number {
  const t = clamp01(value);
  return t * t * (3 - 2 * t);
}

/** Linear 0..1 position of `value` inside `[from, to]`. */
export function ramp(value: number, from: number, to: number): number {
  return clamp01((value - from) / (to - from || 1));
}

/**
 * `boxes` are section rects in viewport coordinates, in document order. The blend starts when the
 * next section's top edge enters the viewport and ends when it reaches the upper fifth.
 */
export function sceneProgress(boxes: readonly SectionBox[], viewport: number): SceneProgress {
  const locals = boxes.map((box) => clamp01(-box.top / Math.max(1, box.height - viewport)));
  let current = 0;
  for (let i = 1; i < boxes.length; i += 1) {
    const box = boxes[i];
    if (box && box.top < viewport) current = i;
  }
  const entering = boxes[current];
  if (!entering || current === 0) return { index: 0, mix: 0, locals };
  const arrival = ramp(entering.top, viewport, viewport * 0.2);
  if (arrival >= 1) return { index: current, mix: 0, locals };
  return { index: current - 1, mix: arrival, locals };
}

/** Tiles on screen in the amnesia scene: 1, then 11 (45k tokens), then 107 (440k tokens). */
export function amnesiaTiles(local: number): number {
  if (local < 0.4) return 1 + 10 * smooth(ramp(local, 0.08, 0.34));
  return 11 + 96 * smooth(ramp(local, 0.44, 0.7));
}
