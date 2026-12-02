/** Motion helpers. Each block plays once, the first time it scrolls into view. */

import { clamp, reducedMotion } from "./dom.ts";

/** How to draw a block: complete, emptied until seen, or playing. */
export type Mode = "rest" | "wait" | "play";

/** Whether blocks may animate: motion is welcome and visibility can be observed. */
export const moving = (): boolean => !reducedMotion.matches && "IntersectionObserver" in window;

/** Calls `step` with 0..1 over `ms` after `delay`; returns a cancel function. */
export function tween(ms: number, step: (t: number) => void, delay = 0): () => void {
  let id = 0;
  let start = 0;
  const tick = (now: number) => {
    start ||= now + delay;
    const t = clamp((now - start) / ms);
    step(t);
    if (t < 1) id = requestAnimationFrame(tick);
  };
  id = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(id);
}

type Play = {
  /** Empties the block. Only runs when the block is about to be seen, so a still page has no holes. */
  readonly wait: () => void;
  readonly play: () => void;
};

/** Whether any part of `target` is inside the viewport right now. */
function onScreen(target: Element): boolean {
  const at = target.getBoundingClientRect();
  return at.top < window.innerHeight && at.bottom > 0;
}

/**
 * Plays a block the first time any part of it is visible. It is emptied only while it is near
 * but not yet on screen, so a block that is on screen is never drawn, emptied and drawn again:
 * after an anchor jump or a scroll restore it plays straight away, from its own empty first frame.
 * Returns a function that forgets the block, for when something else draws it first.
 */
export function onFirstView(target: Element, { wait, play }: Play): () => void {
  if (!moving()) return () => {};
  if (onScreen(target)) {
    wait();
    play();
    return () => {};
  }
  const near = new IntersectionObserver(
    ([entry]) => {
      if (!entry?.isIntersecting) return;
      near.disconnect();
      if (onScreen(target)) return;
      wait();
    },
    { rootMargin: "60% 0px" },
  );
  const seen = new IntersectionObserver(
    ([entry]) => {
      if (!entry?.isIntersecting) return;
      forget();
      play();
    },
    { threshold: 0 },
  );
  const forget = () => {
    near.disconnect();
    seen.disconnect();
  };
  near.observe(target);
  seen.observe(target);
  return forget;
}

/**
 * Plays a chart frame once, the first time it is seen: `data-motion` is "wait", then "go", then
 * "done" after `ms`, when its animations have ended. Redrawing a chart after that, or showing it
 * again after the table view, never replays them.
 */
export function growOnView(frame: HTMLElement, ms: number): void {
  onFirstView(frame, {
    wait: () => {
      frame.dataset.motion = "wait";
    },
    play: () => {
      frame.dataset.motion = "go";
      window.setTimeout(() => settle(frame), ms);
    },
  });
}

/**
 * Ends a frame's entrance when it is redrawn mid-play: the new marks are drawn in full rather
 * than regrowing from empty. A waiting frame stays waiting, and a settled one is left alone.
 */
export function settle(frame: HTMLElement): void {
  if (frame.dataset.motion === "go") frame.dataset.motion = "done";
}

/**
 * Before printing, finishes every block that is still waiting, so paper never gets empty bars.
 * The print stylesheet draws them in full as well; this keeps the two in step.
 */
export function drawAllForPrint(root: ParentNode = document): void {
  for (const block of root.querySelectorAll<HTMLElement>('[data-motion="wait"]')) {
    block.dataset.motion = "go";
  }
}

/** An element that can run a view transition scoped to its own subtree. */
type Scope = HTMLElement & { startViewTransition?: (update: () => void) => unknown };

/**
 * Runs `update` as a view transition scoped to `scope`, so the rest of the page stays live.
 * Without scoped transitions, or with reduced motion, it just runs `update`.
 */
export function morph(scope: HTMLElement, update: () => void): void {
  const target = scope as Scope;
  if (reducedMotion.matches || typeof target.startViewTransition !== "function") update();
  else target.startViewTransition(update);
}

/** Sets the leading number of an element's text to a share of its printed value. */
export function counter(element: Element): (share: number) => void {
  const node = element.firstChild;
  const match = node?.nodeValue?.match(/^([\d.]+)(.*)$/);
  const [, digits = "", rest = ""] = match ?? [];
  const places = (digits.split(".")[1] ?? "").length;
  return (share) => {
    if (node && digits) node.nodeValue = (Number(digits) * share).toFixed(places) + rest;
  };
}
