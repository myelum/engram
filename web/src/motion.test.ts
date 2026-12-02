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
    IntersectionObserver: FakeObserver,
  };
  g.window = win;
  g.IntersectionObserver = FakeObserver;
  const { onFirstView } = await import("./motion.ts");
  const below = { getBoundingClientRect: () => ({ top: 2000, bottom: 2400 }) } as Element;
  return { onFirstView, watches, below };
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

  it("does nothing with reduced motion, so the block stays fully drawn", async () => {
    const { onFirstView, watches, below } = await setup(true);
    const log: string[] = [];
    onFirstView(below, { wait: () => log.push("wait"), play: () => log.push("play") });
    expect(watches).toHaveLength(0);
    expect(log).toEqual([]);
  });
});
