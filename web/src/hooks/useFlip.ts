/** Animates list items from their old position to their new one when the order changes. */

import { type RefObject, useLayoutEffect, useRef } from "react";

export function useFlip(ref: RefObject<HTMLElement | null>, order: string): void {
  const before = useRef(new Map<string, number>());

  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const next = new Map<string, number>();
    for (const item of root.querySelectorAll<HTMLElement>("[data-flip]")) {
      const key = item.dataset.flip ?? "";
      const top = item.offsetTop;
      const old = before.current.get(key);
      next.set(key, top);
      if (!still && old !== undefined && old !== top) {
        item.animate([{ transform: `translateY(${old - top}px)` }, { transform: "none" }], {
          duration: 420,
          easing: "cubic-bezier(0.2, 0.7, 0.15, 1)",
        });
      }
    }
    before.current = next;
  }, [ref, order]);
}
