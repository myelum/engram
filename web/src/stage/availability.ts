/** Whether the WebGL stage failed to start. Chapters then draw still versions of its visuals. */

import { useSyncExternalStore } from "react";

let off = false;
const listeners = new Set<() => void>();

export function markStageOff(): void {
  off = true;
  document.documentElement.dataset.stage = "off";
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useStageOff(): boolean {
  return useSyncExternalStore(subscribe, () => off);
}
