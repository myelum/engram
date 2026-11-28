/**
 * Pure formatting helpers (Europe/Bucharest timestamps, byte/TTL formatting) and
 * deterministic topological DAG layout for the Mission Control graph view.
 */

import type { EdgeItem, StoryItem } from "../../server/types.ts";

const BUCHAREST_TIME_FMT = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Bucharest",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

const BUCHAREST_DATETIME_FMT = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Bucharest",
  month: "short",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/** Formats a UTC Unix timestamp in `HH:MM:SS` Europe/Bucharest time. */
export function formatBucharestTime(unixSecs: number): string {
  return BUCHAREST_TIME_FMT.format(new Date(unixSecs * 1000));
}

/** Formats a UTC Unix timestamp in `DD Mon, HH:MM` Europe/Bucharest time. */
export function formatBucharestDateTime(unixSecs: number): string {
  return BUCHAREST_DATETIME_FMT.format(new Date(unixSecs * 1000));
}

/** Formats a compact relative age string (`12s ago`, `4m ago`, `2h ago`, `3d ago`). */
export function formatRelativeAge(unixSecs: number, nowSecs: number): string {
  const diff = Math.max(0, nowSecs - unixSecs);
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86_400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86_400)}d ago`;
}

/** Formats byte sizes cleanly (`292 KiB`, `53.3 MiB`). */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

/** Formats remaining TTL seconds into `mm:ss`. */
export function formatTtl(seconds: number): string {
  const clamped = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

/** Formats large integers with locale grouping (`72,924`). */
export function formatNumber(value: number): string {
  return new Intl.NumberFormat("en-US").format(value);
}

export type DagNodePosition = {
  readonly story: StoryItem;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly layer: number;
};

export type DagLayout = {
  readonly nodes: readonly DagNodePosition[];
  readonly edges: readonly {
    readonly from: DagNodePosition;
    readonly to: DagNodePosition;
    readonly key: string;
  }[];
  readonly width: number;
  readonly height: number;
};

const NODE_W = 228;
const NODE_H = 82;
const COL_GAP = 86;
const ROW_GAP = 22;
const PAD_X = 28;
const PAD_Y = 28;

/**
 * Computes a deterministic left-to-right topological DAG layout where prerequisites sit
 * to the left of the stories they unblock (`requires -> story`).
 */
export function computeDagLayout(
  stories: readonly StoryItem[],
  edges: readonly EdgeItem[],
): DagLayout {
  const byId = new Map<string, StoryItem>();
  for (const s of stories) byId.set(s.id, s);

  const visibleEdges = edges.filter((e) => byId.has(e.story) && byId.has(e.requires));
  const prereqs = new Map<string, string[]>();
  for (const s of stories) prereqs.set(s.id, []);
  for (const e of visibleEdges) {
    prereqs.get(e.story)?.push(e.requires);
  }

  const layerMemo = new Map<string, number>();
  const visiting = new Set<string>();

  function depthOf(id: string): number {
    const cached = layerMemo.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const deps = prereqs.get(id) ?? [];
    let maxParent = -1;
    for (const dep of deps) {
      maxParent = Math.max(maxParent, depthOf(dep));
    }
    visiting.delete(id);
    const depth = maxParent + 1;
    layerMemo.set(id, depth);
    return depth;
  }

  const columns = new Map<number, StoryItem[]>();
  for (const s of stories) {
    const layer = depthOf(s.id);
    const col = columns.get(layer) ?? [];
    col.push(s);
    columns.set(layer, col);
  }

  const sortedLayers = Array.from(columns.keys()).sort((a, b) => a - b);
  const positionedById = new Map<string, DagNodePosition>();
  const nodes: DagNodePosition[] = [];
  let maxRows = 1;

  for (const layer of sortedLayers) {
    const col = columns.get(layer) ?? [];
    col.sort((a, b) => {
      if (a.epic !== b.epic) return a.epic.localeCompare(b.epic);
      if (b.priority !== a.priority) return b.priority - a.priority;
      return a.id.localeCompare(b.id);
    });
    maxRows = Math.max(maxRows, col.length);

    col.forEach((story, rowIndex) => {
      const pos: DagNodePosition = {
        story,
        x: PAD_X + layer * (NODE_W + COL_GAP),
        y: PAD_Y + rowIndex * (NODE_H + ROW_GAP),
        width: NODE_W,
        height: NODE_H,
        layer,
      };
      positionedById.set(story.id, pos);
      nodes.push(pos);
    });
  }

  const layoutEdges: { from: DagNodePosition; to: DagNodePosition; key: string }[] = [];
  for (const e of visibleEdges) {
    const from = positionedById.get(e.requires);
    const to = positionedById.get(e.story);
    if (from && to) {
      layoutEdges.push({ from, to, key: `${e.requires}->${e.story}` });
    }
  }

  const colCount = Math.max(1, sortedLayers.length);
  const width = PAD_X * 2 + colCount * NODE_W + Math.max(0, colCount - 1) * COL_GAP;
  const height = PAD_Y * 2 + maxRows * NODE_H + Math.max(0, maxRows - 1) * ROW_GAP;
  return { nodes, edges: layoutEdges, width, height };
}
