/**
 * Reactive hook tracking the user's `prefers-reduced-motion: reduce` setting.
 */

import { useMediaQuery } from "./useMediaQuery.ts";

export function useReducedMotion(): boolean {
  return useMediaQuery("(prefers-reduced-motion: reduce)");
}
