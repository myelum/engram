/** Reads a section's scroll progress as a value React can render, only when the value changes. */

import { type RefObject, useEffect, useState } from "react";
import { clamp01 } from "../lib/progress.ts";

export function useScrubbed<T>(ref: RefObject<HTMLElement | null>, read: (local: number) => T): T {
  const [value, setValue] = useState<T>(() => read(0));

  useEffect(() => {
    let frame = 0;
    const measure = (): void => {
      frame = 0;
      const box = ref.current?.getBoundingClientRect();
      if (!box) return;
      setValue(read(clamp01(-box.top / Math.max(1, box.height - window.innerHeight))));
    };
    const schedule = (): void => {
      frame ||= requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [ref, read]);

  return value;
}
