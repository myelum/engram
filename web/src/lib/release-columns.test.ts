/** Releasing means editing the list only: columns, ranges and discs must follow any list. */

import { describe, expect, it } from "bun:test";
import type { Release } from "./content.ts";
import { columnOffsets, discGrid, type ReleaseColumn, releaseColumns } from "./release-columns.ts";

const list = (...versions: string[]): Release[] =>
  versions.map((version) => ({ version, title: `Title ${version}`, detail: "" }));
const minors = (major: number, count: number): string[] =>
  Array.from({ length: count }, (_, minor) => `${major}.${minor}`);

function label(column: ReleaseColumn): string {
  if (column.kind === "release") return column.release.version;
  return column.kind === "older" ? `older ${column.range}` : `planned ${column.planned.version}`;
}

const columns = (versions: string[], next: string) =>
  releaseColumns(list(...versions), { version: next, items: [] });

describe("releaseColumns", () => {
  it("gives today's list seven columns, one per release and the planned one", () => {
    const row = columns(minors(1, 6), "1.6");
    expect(row.map(label)).toEqual(["1.0", "1.1", "1.2", "1.3", "1.4", "1.5", "planned 1.6"]);
    expect(row.map((c) => c.kind === "release" && c.disc.bands)).toEqual([1, 2, 3, 4, 5, 6, false]);
  });

  it("folds the older releases once more than six have shipped", () => {
    const row = columns(minors(1, 7), "1.7");
    expect(row.map(label)).toEqual([
      "older 1.0–1.1",
      "1.2",
      "1.3",
      "1.4",
      "1.5",
      "1.6",
      "planned 1.7",
    ]);
    expect(row[0]).toMatchObject({ discs: [{ major: "1", bands: 2, of: 7 }] });
  });

  it("never exceeds seven columns and starts a new disc at each major", () => {
    const row = columns([...minors(1, 7), ...minors(2, 4), ...minors(3, 3)], "3.3");
    expect(row).toHaveLength(7);
    expect(row.map(label)).toEqual([
      "older 1.0–2.1",
      "2.2",
      "2.3",
      "3.0",
      "3.1",
      "3.2",
      "planned 3.3",
    ]);
    expect(row.flatMap((c) => (c.kind === "release" ? [c.disc.bands] : []))).toEqual([
      3, 4, 1, 2, 3,
    ]);
    expect(row[0]).toMatchObject({
      discs: [
        { major: "1", bands: 7, of: 7 },
        { major: "2", bands: 2, of: 4 },
      ],
    });
    const restart = columns([...minors(1, 2), "2.0", "3.0"], "3.1");
    expect(restart.flatMap((c) => (c.kind === "release" ? [c.disc.bands] : []))).toEqual([
      1, 2, 1, 1,
    ]);
  });
});

describe("no announced release", () => {
  it("ends the row at the newest release when nothing is planned", () => {
    const row = releaseColumns(list(...minors(1, 7)), undefined);
    expect(row.map(label)).toEqual(["older 1.0–1.1", "1.2", "1.3", "1.4", "1.5", "1.6"]);
  });
});

describe("version order", () => {
  it("sorts an unsorted list by numeric version, patch versions included", () => {
    const row = columns(["2.0", "1.10", "1.2.1", "1.3", "1.2", "1.0"], "2.1");
    expect(row.map(label)).toEqual(["1.0", "1.2", "1.2.1", "1.3", "1.10", "2.0", "planned 2.1"]);
    expect(row.flatMap((c) => (c.kind === "release" ? [c.disc.bands] : []))).toEqual([
      1, 2, 3, 4, 5, 1,
    ]);
  });

  it("folds the oldest releases of an unsorted list", () => {
    const row = columns(["1.5", "2.0", "1.0", "1.4", "1.2", "1.6", "1.1", "1.3"], "2.1");
    expect(row.map(label)).toEqual([
      "older 1.0–1.2",
      "1.3",
      "1.4",
      "1.5",
      "1.6",
      "2.0",
      "planned 2.1",
    ]);
    expect(row[0]).toMatchObject({ discs: [{ major: "1", bands: 3, of: 7 }] });
  });
});

describe("column geometry", () => {
  it("centres any number of columns, one column width apart", () => {
    const seven = columnOffsets(7, 1.6);
    expect(seven[3]).toBe(0);
    expect(seven[6]).toBeCloseTo(-(seven[0] ?? 0), 10);
    const four = columnOffsets(4, 1.6);
    expect((four[1] ?? 0) - (four[0] ?? 0)).toBeCloseTo((seven[1] ?? 0) - (seven[0] ?? 0), 10);
    expect((four[1] ?? 0) + (four[2] ?? 0)).toBeCloseTo(0, 10);
  });

  it("keeps small discs apart and inside the room of one full disc", () => {
    for (let count = 1; count <= 12; count += 1) {
      const { slots } = discGrid(count);
      expect(slots).toHaveLength(count);
      slots.forEach((a, i) => {
        expect(Math.abs(a.x) + a.scale).toBeLessThanOrEqual(1);
        expect(Math.abs(a.y) + a.scale).toBeLessThanOrEqual(1);
        for (const b of slots.slice(i + 1)) {
          expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(a.scale + b.scale);
        }
      });
    }
  });
});
