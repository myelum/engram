/** The release row as columns, derived from the release list alone. No DOM, no stage, no I/O. */

import type { PlannedRelease, Release } from "./content.ts";

/** Most shipped releases that each keep a column of their own. */
const OWN_COLUMNS = 6;
/** A column's share of the window width; `closing.css` sets the same 13.8vw. */
const COLUMN_VW = 0.138;
/** Half the height the release camera sees: it stands 12.4 away with a 40 degree view. */
const HALF_VIEW = 12.4 * Math.tan((20 * Math.PI) / 180);

/** A major version's disc as one release left it. */
export type Disc = {
  readonly major: string;
  /** Bands engraved so far: one for each release of this major. */
  readonly bands: number;
  /** Bands the major holds once all its shipped releases are engraved. */
  readonly of: number;
};

export type ReleaseColumn =
  | { readonly kind: "release"; readonly release: Release; readonly disc: Disc }
  | {
      /** The releases folded together once more than `OWN_COLUMNS` have shipped. */
      readonly kind: "older";
      readonly range: string;
      readonly releases: readonly Release[];
      /** One disc per major among them, as the last folded release of that major left it. */
      readonly discs: readonly Disc[];
    }
  | { readonly kind: "planned"; readonly planned: PlannedRelease };

type Engraved = { readonly release: Release; readonly disc: Disc };

const majorOf = (release: Release): string => release.version.split(".")[0] ?? release.version;

/** Oldest first, comparing version parts as numbers: 1.2, 1.2.1, 1.10. */
const byVersion = (a: Release, b: Release): number =>
  a.version.localeCompare(b.version, "en", { numeric: true });

function engrave(releases: readonly Release[]): readonly Engraved[] {
  const majors = releases.map(majorOf);
  return releases.map((release, i) => {
    const major = majorOf(release);
    const bands = majors.slice(0, i + 1).filter((other) => other === major).length;
    const of = majors.filter((other) => other === major).length;
    return { release, disc: { major, bands, of } };
  });
}

function olderColumn(folded: readonly Engraved[]): ReleaseColumn {
  const releases = folded.map(({ release }) => release);
  // A later entry replaces an earlier one of the same major, and keeps its place in the order.
  const discs = new Map(folded.map(({ disc }) => [disc.major, disc]));
  return {
    kind: "older",
    range: `${releases[0]?.version}–${releases.at(-1)?.version}`,
    releases,
    discs: [...discs.values()],
  };
}

/**
 * The row, oldest first whatever order the list is in: at most `OWN_COLUMNS` shipped columns,
 * then the planned release if one is announced.
 */
export function releaseColumns(
  releases: readonly Release[],
  planned: PlannedRelease | undefined,
): readonly ReleaseColumn[] {
  const all = engrave(releases.toSorted(byVersion));
  // The older column takes one of the places, so one release fewer keeps its own.
  const folded = all.length > OWN_COLUMNS ? all.length - (OWN_COLUMNS - 1) : 0;
  return [
    ...(folded > 0 ? [olderColumn(all.slice(0, folded))] : []),
    ...all.slice(folded).map((entry): ReleaseColumn => ({ kind: "release", ...entry })),
    ...(planned ? [{ kind: "planned", planned } as const] : []),
  ];
}

const columnWidth = (aspect: number): number => COLUMN_VW * 2 * HALF_VIEW * aspect;

/** Horizontal centre of each column on the stage, for a window of this aspect ratio. */
export function columnOffsets(count: number, aspect: number): readonly number[] {
  const width = columnWidth(aspect);
  return Array.from({ length: count }, (_, i) => (i - (count - 1) / 2) * width);
}

/** Stage radius of a full-size disc: a figure is a little narrower than its column. */
export const discRadius = (aspect: number): number => columnWidth(aspect) * 0.43;

/** A small disc's place in the older column, in units of a full disc's radius; `y` points up. */
export type DiscSlot = { readonly x: number; readonly y: number; readonly scale: number };

/** Packs `count` small discs into the room one full disc takes, centring a short last row. */
export function discGrid(count: number): { readonly slots: readonly DiscSlot[] } {
  const cols = Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / cols);
  const scale = Math.min(0.72, 0.94 / cols);
  const slots = Array.from({ length: count }, (_, i) => {
    const row = Math.floor(i / cols);
    const inRow = Math.min(cols, count - row * cols);
    const x = ((i % cols) - (inRow - 1) / 2) * (2 / cols);
    const y = ((rows - 1) / 2 - row) * (2 / cols);
    return { x, y, scale };
  });
  return { slots };
}
