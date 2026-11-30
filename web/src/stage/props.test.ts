/** The line work over the release particles must follow the window and the column model. */

import { afterAll, describe, expect, it } from "bun:test";
import { type Group, type LineSegments, Scene } from "three";
import { createEngraving } from "./engraving.ts";
import { releaseDiscs, releaseFigure } from "./formations/plates.ts";
import { createProps } from "./props.ts";

const view = { innerWidth: 0, innerHeight: 826 };
const before = Reflect.get(globalThis, "window");
Reflect.set(globalThis, "window", view);
afterAll(() => {
  Reflect.set(globalThis, "window", before);
});

/** Release figures are the only line work set off the centre line. */
function offCentre(world: Scene): Group[] {
  return world.children.filter((child): child is Group => child.position.x !== 0);
}

function outerRadius(group: Group): number {
  const radii = (group.children as LineSegments[]).map((line) => {
    line.geometry.computeBoundingSphere();
    return line.geometry.boundingSphere?.radius ?? 0;
  });
  return Math.max(...radii) * group.scale.x;
}

/** Builds the stage props at one window width, then resizes to another. */
function resized(from: number, to: number): Group[] {
  const world = new Scene();
  view.innerWidth = from;
  const props = createProps(world);
  view.innerWidth = to;
  props.layout(to < 900, to, view.innerHeight);
  const groups = offCentre(world);
  return groups.sort((a, b) => a.position.x - b.position.x);
}

function expectInPlace(groups: readonly Group[], width: number): void {
  // A disc on the centre line is not told apart from the other scenes' line work.
  const discs = releaseDiscs(width / view.innerHeight).filter((disc) => disc.center[0] !== 0);
  const expected = discs.toSorted((a, b) => a.center[0] - b.center[0]);
  expect(groups.map((group) => group.position.x)).toEqual(expected.map((disc) => disc.center[0]));
  groups.forEach((group, i) => {
    expect(outerRadius(group)).toBeLessThanOrEqual((expected[i]?.radius ?? 0) * 1.012);
  });
}

describe("release line work", () => {
  it("moves and resizes with the window", () => {
    expectInPlace(resized(1912, 1600), 1600);
  });

  it("appears when a stacked window widens", () => {
    expectInPlace(resized(800, 1600), 1600);
  });

  it("goes away when the window narrows to the stacked layout", () => {
    expect(resized(1600, 800)).toHaveLength(0);
  });

  it("finishes drawing every band of a long major", () => {
    const engraving = createEngraving(releaseFigure({ bands: 24, of: 24 }), 1);
    engraving.update(0, 1, 1);
    for (const line of engraving.group.children as LineSegments[]) {
      const total = line.geometry.getAttribute("position").count;
      expect(line.geometry.drawRange.count).toBe(total);
    }
    engraving.dispose();
  });
});
