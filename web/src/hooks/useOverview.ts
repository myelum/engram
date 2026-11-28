/**
 * Read-only telemetry hook fetching strictly safe aggregate metrics from `/api/overview`.
 * Polls politely every 30 seconds while visible and degrades gracefully when telemetry is empty.
 */

import { useEffect, useState } from "react";
import type { OverviewPayload } from "../../server/types.ts";

export type OverviewState = {
  readonly overview: OverviewPayload | null;
  readonly isLive: boolean;
  readonly lastSyncAt: number | null;
};

const POLL_INTERVAL_MS = 30_000;

/** Fetches safe aggregate Engram telemetry with timeout and graceful fallback. */
export function useOverview(): OverviewState {
  const [overview, setOverview] = useState<OverviewPayload | null>(null);
  const [isLive, setIsLive] = useState(false);
  const [lastSyncAt, setLastSyncAt] = useState<number | null>(null);

  useEffect(() => {
    let active = true;

    async function load() {
      try {
        const res = await fetch("/api/overview", {
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(8_000),
        });
        if (!res.ok) return;
        const data = (await res.json()) as OverviewPayload;
        if (!active || typeof data.serverTime !== "number" || !data.totals) return;
        setOverview(data);
        setLastSyncAt(data.serverTime);
        setIsLive(true);
      } catch {
        // Keep last good snapshot or graceful built-in defaults without console noise.
      }
    }

    void load();
    const timer = window.setInterval(() => {
      if (!document.hidden) void load();
    }, POLL_INTERVAL_MS);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  return { overview, isLive, lastSyncAt };
}
