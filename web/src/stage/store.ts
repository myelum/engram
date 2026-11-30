/** Parameters the page hands to the 3D stage. Plain module state, so chapters work before it loads. */

import type { PacketPart } from "../lib/tiles.ts";

export type SceneId =
  | "top"
  | "amnesia"
  | "ledger"
  | "engrave"
  | "heat"
  | "handoff"
  | "trust"
  | "leases"
  | "evidence"
  | "releases"
  | "start";

export type StageParams = {
  readonly headSeed: string;
  readonly engraveSeed: string;
  readonly heatDay: number;
  readonly packet: readonly PacketPart[];
  readonly recallEdited: boolean;
  readonly leaseStep: number;
};

export type Anchor = {
  readonly element: HTMLElement;
  readonly scene: SceneId;
  readonly point: readonly [number, number, number];
};

type Listener = (params: StageParams, changed: readonly (keyof StageParams)[]) => void;

let params: StageParams = {
  headSeed: "engram",
  engraveSeed: "Verify file bytes even when size and mtime match.",
  heatDay: 0,
  packet: [],
  recallEdited: false,
  leaseStep: 0,
};

const listeners = new Set<Listener>();
export const anchors = new Set<Anchor>();

export const stageStore = {
  get: (): StageParams => params,
  set(update: Partial<StageParams>): void {
    const changed = (Object.keys(update) as (keyof StageParams)[]).filter(
      (key) => update[key] !== params[key],
    );
    if (changed.length === 0) return;
    params = { ...params, ...update };
    for (const listener of listeners) listener(params, changed);
  },
  subscribe(listener: Listener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};
