/** onFirstView must never leave a block empty while any part of it is on screen. */

import { afterEach, describe, expect, it } from "bun:test";

type Seen = { isIntersecting: boolean };
type Watch = { init: IntersectionObserverInit; fire: (seen: boolean) => void; live: boolean };

const g = globalThis as Record<string, unknown>;
/** One media-query object for the whole file: motion.ts reads it once, at import. */
const media = { matches: false };

/** Installs a fake window whose observers are recorded, and loads motion.ts against it. */
async function setup(reduce = false) {
  const watches: Watch[] = [];
  const timers: (() => void)[] = [];
  class FakeObserver {
    private readonly watch: Watch;
    constructor(callback: (entries: Seen[]) => void, init: IntersectionObserverInit = {}) {
      this.watch = {
        init,
        live: true,
        fire: (isIntersecting) => this.watch.live && callback([{ isIntersecting }]),
      };
      watches.push(this.watch);
    }
    observe() {}
    disconnect() {
      this.watch.live = false;
    }
  }
  media.matches = reduce;
  const win = {
    matchMedia: () => media,
    innerHeight: 800,
    setTimeout: (run: () => void) => timers.push(run),
    IntersectionObserver: FakeObserver,
  };
  g.window = win;
  g.IntersectionObserver = FakeObserver;
  const { onFirstView } = await import("./motion.ts");
  const place = { top: 2000, bottom: 2400 };
  const below = { getBoundingClientRect: () => place } as Element;
  return { onFirstView, watches, below, place, timers };
}

afterEach(() => {
  delete g.window;
  delete g.IntersectionObserver;
});

/** The bottom inset of a root margin, in percent: negative shrinks the viewport. */
const bottomInset = (margin = "0px"): number => {
  const parts = margin.split(/\s+/);
  const bottom = parts[2] ?? parts[0] ?? "0px";
  return Number.parseFloat(bottom);
};

describe("onFirstView", () => {
  it("draws a block that stops in the bottom band of the viewport", async () => {
    const { onFirstView, watches, below } = await setup();
    const log: string[] = [];
    onFirstView(below, { wait: () => log.push("wait"), play: () => log.push("play") });
    // The block scrolls to the foot of the viewport: only the nearest observers can see it.
    for (const watch of watches) if (bottomInset(watch.init.rootMargin) >= 0) watch.fire(true);
    expect(log.at(-1)).toBe("play");
  });

  it("never insets the bottom of the viewport for any observer", async () => {
    const { onFirstView, watches, below } = await setup();
    onFirstView(below, { wait: () => {}, play: () => {} });
    expect(watches.length).toBeGreaterThan(0);
    for (const watch of watches)
      expect(bottomInset(watch.init.rootMargin)).toBeGreaterThanOrEqual(0);
  });

  it("empties a block only before it plays, and plays it once seen", async () => {
    const { onFirstView, watches, below } = await setup();
    const log: string[] = [];
    onFirstView(below, { wait: () => log.push("wait"), play: () => log.push("play") });
    for (const watch of watches) watch.fire(true);
    expect(log).toEqual(["wait", "play"]);
  });

  it("never empties a block that is already on screen when its observers fire", async () => {
    const { onFirstView, watches, below, place } = await setup();
    const log: string[] = [];
    onFirstView(below, { wait: () => log.push("wait"), play: () => log.push("play") });
    // An anchor jump or a scroll restore: the block is on screen before either observer reports.
    place.top = 100;
    place.bottom = 500;
    for (const watch of watches) watch.fire(true);
    expect(log).toEqual(["play"]);
  });

  it("plays a block that was never armed without emptying it first", async () => {
    const { onFirstView, watches, below } = await setup();
    const log: string[] = [];
    onFirstView(below, { wait: () => log.push("wait"), play: () => log.push("play") });
    watches.at(-1)?.fire(true);
    expect(log).toEqual(["play"]);
  });

  it("empties a block that is near, then plays it when seen", async () => {
    const { onFirstView, watches, below } = await setup();
    const log: string[] = [];
    onFirstView(below, { wait: () => log.push("wait"), play: () => log.push("play") });
    watches[0]?.fire(true);
    expect(log).toEqual(["wait"]);
    watches[1]?.fire(true);
    expect(log).toEqual(["wait", "play"]);
  });

  it("does nothing with reduced motion, so the block stays fully drawn", async () => {
    const { onFirstView, watches, below } = await setup(true);
    const log: string[] = [];
    onFirstView(below, { wait: () => log.push("wait"), play: () => log.push("play") });
    expect(watches).toHaveLength(0);
    expect(log).toEqual([]);
  });
});

describe("drawAllForPrint", () => {
  it("finishes only the blocks that are still waiting", async () => {
    const { drawAllForPrint } = await setup().then(async () => import("./motion.ts"));
    const block = (motion: string) => ({ dataset: { motion } });
    const [waiting, going, done] = [block("wait"), block("go"), block("done")];
    const root = {
      querySelectorAll: (selector: string) => {
        expect(selector).toBe('[data-motion="wait"]');
        return [waiting];
      },
    };
    drawAllForPrint(root as unknown as ParentNode);
    expect(waiting.dataset.motion).toBe("go");
    expect([going.dataset.motion, done.dataset.motion]).toEqual(["go", "done"]);
  });
});

type Frame = HTMLElement & { dataset: { motion?: string } };
const frameAt = (top: number): Frame =>
  ({ dataset: {}, getBoundingClientRect: () => ({ top, bottom: top + 300 }) }) as unknown as Frame;

describe("growOnView and settle", () => {
  it("plays once and settles to done, so a redraw never replays the animation", async () => {
    const { timers } = await setup();
    const { growOnView, settle } = await import("./motion.ts");
    const frame = frameAt(100);
    growOnView(frame, 2000);
    expect(frame.dataset.motion).toBe("go");
    expect(timers).toHaveLength(1);
    timers[0]?.();
    expect(frame.dataset.motion).toBe("done");
    settle(frame);
    expect(frame.dataset.motion).toBe("done");
  });

  it("ends a play that a redraw interrupts, instead of regrowing the new marks", async () => {
    await setup();
    const { settle } = await import("./motion.ts");
    const frame = frameAt(100);
    frame.dataset.motion = "go";
    settle(frame);
    expect(frame.dataset.motion).toBe("done");
  });

  it("leaves a waiting frame waiting, so it still plays when seen", async () => {
    await setup();
    const { settle } = await import("./motion.ts");
    const frame = frameAt(100);
    frame.dataset.motion = "wait";
    settle(frame);
    expect(frame.dataset.motion).toBe("wait");
  });
});
