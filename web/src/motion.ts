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

/**
 * Plays a block the first time any part of it is visible; it is emptied only just before that,
 * so a block on screen is never left empty. Returns a function that forgets the block, for when
 * something else draws it first.
 */
export function onFirstView(target: Element, { wait, play }: Play): () => void {
  if (!moving()) return () => {};
  const at = target.getBoundingClientRect();
  if (at.top < window.innerHeight && at.bottom > 0) {
    wait();
    play();
    return () => {};
  }
  let waiting = false;
  const arm = () => {
    if (!waiting) wait();
    waiting = true;
  };
  const near = new IntersectionObserver(
    ([entry]) => {
      if (!entry?.isIntersecting) return;
      near.disconnect();
      arm();
    },
    { rootMargin: "60% 0px" },
  );
  const seen = new IntersectionObserver(
    ([entry]) => {
      if (!entry?.isIntersecting) return;
      forget();
      arm();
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
