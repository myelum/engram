/** Arrow keys move one tab stop across a chart's marks, in 2D for the grid and 1D for bars. */

import { describe, expect, it } from "bun:test";
import { type KeyLike, moveWithKey, nextIndex, type Stop, setStop } from "./rove.ts";

type Mark = Stop & { tabindex: string; focused: number };

/** `count` marks that record their tabindex and how often they took focus. */
function marks(count: number): Mark[] {
  return Array.from({ length: count }, () => {
    const mark: Mark = {
      tabindex: "",
      focused: 0,
      focus: () => {
        mark.focused += 1;
      },
      setAttribute: (name, value) => {
        if (name === "tabindex") mark.tabindex = value;
      },
    };
    return mark;
  });
}

function press(key: string, held: Partial<KeyLike> = {}) {
  const event = {
    key,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    shiftKey: false,
    prevented: false,
    ...held,
    preventDefault() {
      event.prevented = true;
    },
  };
  return event;
}

/** The 4x4 grid: index = row * 4 + column. */
const GRID = 4;
const stops = (list: Mark[]) => list.map((m) => m.tabindex);

describe("nextIndex on the 4x4 grid", () => {
  it("moves one cell left and right inside a row, and stops at its edges", () => {
    expect(nextIndex("ArrowRight", 5, 16, GRID)).toBe(6);
    expect(nextIndex("ArrowLeft", 5, 16, GRID)).toBe(4);
    expect(nextIndex("ArrowRight", 7, 16, GRID)).toBeNull();
    expect(nextIndex("ArrowLeft", 8, 16, GRID)).toBeNull();
  });

  it("moves one row up and down in the same column, and stops at the edges", () => {
    expect(nextIndex("ArrowDown", 5, 16, GRID)).toBe(9);
    expect(nextIndex("ArrowUp", 5, 16, GRID)).toBe(1);
    expect(nextIndex("ArrowUp", 2, 16, GRID)).toBeNull();
    expect(nextIndex("ArrowDown", 14, 16, GRID)).toBeNull();
  });

  it("sends Home and End to the row's ends, and with Ctrl to the grid's", () => {
    expect(nextIndex("Home", 6, 16, GRID)).toBe(4);
    expect(nextIndex("End", 5, 16, GRID)).toBe(7);
    expect(nextIndex("Home", 6, 16, GRID, true)).toBe(0);
    expect(nextIndex("End", 6, 16, GRID, true)).toBe(15);
  });

  it("ignores keys that mean nothing here", () => {
    expect(nextIndex("a", 5, 16, GRID)).toBeNull();
    expect(nextIndex("PageDown", 5, 16, GRID)).toBeNull();
  });
});

describe("nextIndex on the release bars (one column)", () => {
  it("moves with Up and Down, and leaves Left and Right to the page", () => {
    expect(nextIndex("ArrowDown", 3, 12, 1)).toBe(4);
    expect(nextIndex("ArrowUp", 3, 12, 1)).toBe(2);
    expect(nextIndex("ArrowLeft", 3, 12, 1)).toBeNull();
    expect(nextIndex("ArrowRight", 3, 12, 1)).toBeNull();
  });

  it("stops at both ends so the page can scroll on", () => {
    expect(nextIndex("ArrowUp", 0, 12, 1)).toBeNull();
    expect(nextIndex("ArrowDown", 11, 12, 1)).toBeNull();
  });

  it("sends Home and End to the first and last bar", () => {
    expect(nextIndex("Home", 7, 12, 1)).toBe(0);
    expect(nextIndex("End", 7, 12, 1)).toBe(11);
  });
});

describe("moveWithKey", () => {
  it("is one tab stop: only the active mark has tabindex 0", () => {
    const list = marks(16);
    setStop(list, 0);
    expect(stops(list).filter((t) => t === "0")).toHaveLength(1);
    expect(stops(list).filter((t) => t === "-1")).toHaveLength(15);
  });

  it("moves the stop and the focus, and stops the page scrolling", () => {
    const list = marks(16);
    setStop(list, 5);
    const event = press("ArrowDown");
    expect(moveWithKey(event, list, list[5] as Mark, GRID)).toBe(true);
    expect(event.prevented).toBe(true);
    expect(list[9]?.focused).toBe(1);
    expect(stops(list).indexOf("0")).toBe(9);
    expect(stops(list).filter((t) => t === "0")).toHaveLength(1);
  });

  it("leaves the event alone at an edge, so the page scrolls", () => {
    const list = marks(12);
    setStop(list, 0);
    const event = press("ArrowUp");
    expect(moveWithKey(event, list, list[0] as Mark, 1)).toBe(false);
    expect(event.prevented).toBe(false);
    expect(list.map((m) => m.focused)).toEqual(Array(12).fill(0));
  });

  it("walks the grid corner to corner with the arrows", () => {
    const list = marks(16);
    setStop(list, 0);
    let at = 0;
    for (const key of [
      "ArrowRight",
      "ArrowRight",
      "ArrowRight",
      "ArrowDown",
      "ArrowDown",
      "ArrowDown",
    ]) {
      expect(moveWithKey(press(key), list, list[at] as Mark, GRID)).toBe(true);
      at = stops(list).indexOf("0");
    }
    expect(at).toBe(15);
  });

  it("ignores modified keys and marks it does not know", () => {
    const list = marks(16);
    setStop(list, 5);
    for (const held of [
      { altKey: true },
      { metaKey: true },
      { shiftKey: true },
      { ctrlKey: true },
    ]) {
      const event = press("ArrowRight", held);
      expect(moveWithKey(event, list, list[5] as Mark, GRID)).toBe(false);
      expect(event.prevented).toBe(false);
    }
    expect(moveWithKey(press("ArrowRight"), list, marks(1)[0] as Mark, GRID)).toBe(false);
  });

  it("jumps to the whole grid's ends with Ctrl+Home and Ctrl+End", () => {
    const list = marks(16);
    setStop(list, 6);
    expect(moveWithKey(press("End", { ctrlKey: true }), list, list[6] as Mark, GRID)).toBe(true);
    expect(stops(list).indexOf("0")).toBe(15);
    expect(moveWithKey(press("Home", { ctrlKey: true }), list, list[15] as Mark, GRID)).toBe(true);
    expect(stops(list).indexOf("0")).toBe(0);
  });
});
