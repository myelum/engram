import { afterEach, describe, expect, it } from "bun:test";
import { DRUM, fitText, flap, flapsBetween } from "./flap.ts";

describe("a split-flap tile", () => {
  it("does not move when the letter stays", () => {
    expect(flapsBetween("A", "A")).toEqual([]);
  });

  it("turns forward through the drum and lands on the new letter", () => {
    expect(flapsBetween("A", "D")).toEqual(["B", "C", "D"]);
  });

  it("wraps past the end of the drum instead of turning back", () => {
    const last = DRUM.at(-1) ?? "";
    expect(flapsBetween(last, "A")).toEqual([" ", "A"]);
  });

  it("shows at most the last few flaps of a long way round", () => {
    const flaps = flapsBetween("B", "A", 6);
    expect(flaps).toHaveLength(6);
    expect(flaps.at(-1)).toBe("A");
  });

  it("drops straight to a letter the drum lacks", () => {
    expect(flapsBetween("A", "é")).toEqual(["é"]);
  });
});

describe("board text", () => {
  it("is upper-cased and padded to the row width", () => {
    expect(fitText("Holds", 6)).toBe("HOLDS ");
  });

  it("is cut to the row width", () => {
    expect(fitText("cargo test retry --all", 16)).toBe("CARGO TEST RETRY");
  });
});

/** A tile-writing stand-in for the DOM, so a row can run without a browser. */
function fakeRow(text: string): { el: HTMLElement; writes: string[] } {
  const writes: string[] = [];
  const tile = () => {
    let t = "";
    return {
      dataset: {},
      get textContent() {
        return t;
      },
      set textContent(v: string) {
        t = v;
        writes.push(v);
      },
    };
  };
  const g = globalThis as Record<string, unknown>;
  g.window = { matchMedia: () => ({ matches: false }), setTimeout, clearTimeout };
  g.document = { createElement: tile };
  const el = { dataset: { width: String(text.length) }, textContent: text, append() {} };
  return { el: el as unknown as HTMLElement, writes };
}

describe("a flap row", () => {
  afterEach(() => {
    const g = globalThis as Record<string, unknown>;
    delete g.window;
    delete g.document;
  });

  it("flips back in after a reset to blank", async () => {
    const { el, writes } = fakeRow("NEXT");
    const row = flap(el);
    row.reset("");
    writes.length = 0;
    await row.set("NEXT", 0);
    expect(writes.length).toBeGreaterThan(0);
    expect(writes.slice(-4).join("")).toContain("T");
  });

  it("settles a flip that a newer one replaced", async () => {
    const { el } = fakeRow("AB");
    const row = flap(el);
    let settled = false;
    void row.set("ZZ", 500).then(() => {
      settled = true;
    });
    await row.set("CD", 0);
    expect(settled).toBe(true);
  });
});
