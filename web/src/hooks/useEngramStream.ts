/**
 * Real-time SSE hook subscribing to `/api/stream`, maintaining live overview + selected project
 * state, connection status, Europe/Bucharest sync clock, and a 1-second tick for TTL meters.
 */

import { useEffect, useState } from "react";
import type {
  OverviewPayload,
  ProjectDetailPayload,
  StreamSnapshotEvent,
} from "../../server/types.ts";

export type StreamConnectionState = "connecting" | "connected" | "reconnecting" | "offline";

export type EngramStreamState = {
  readonly status: StreamConnectionState;
  readonly overview: OverviewPayload | null;
  readonly detail: ProjectDetailPayload | null;
  readonly lastSyncAt: number | null;
  readonly nowSecs: number;
  readonly error: string | null;
};

/** Streams real-time Engram project snapshots over SSE with automatic fallback and TTL ticking. */
export function useEngramStream(selectedSlug: string | null): EngramStreamState {
  const [status, setStatus] = useState<StreamConnectionState>("connecting");
  const [overview, setOverview] = useState<OverviewPayload | null>(null);
  const [detail, setDetail] = useState<ProjectDetailPayload | null>(null);
  const [lastSyncAt, setLastSyncAt] = useState<number | null>(null);
  const [nowSecs, setNowSecs] = useState<number>(() => Math.floor(Date.now() / 1000));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const query = selectedSlug ? `?project=${encodeURIComponent(selectedSlug)}` : "";
    const source = new EventSource(`/api/stream${query}`);
    let closed = false;

    setStatus("connecting");
    setError(null);

    const onSnapshot = (event: MessageEvent<string>) => {
      if (closed) return;
      try {
        const parsed = JSON.parse(event.data) as StreamSnapshotEvent;
        setOverview(parsed.overview);
        setDetail(parsed.detail);
        setLastSyncAt(parsed.serverTime);
        setNowSecs(Math.floor(Date.now() / 1000));
        setStatus("connected");
        setError(null);
      } catch {
        setError("Received malformed snapshot event from server.");
      }
    };

    const onHeartbeat = (event: MessageEvent<string>) => {
      if (closed) return;
      try {
        const parsed = JSON.parse(event.data) as { serverTime?: number };
        if (typeof parsed.serverTime === "number") {
          setLastSyncAt(parsed.serverTime);
        }
        setStatus("connected");
      } catch {
        // Ignore malformed heartbeat payload.
      }
    };

    source.addEventListener("snapshot", onSnapshot as EventListener);
    source.addEventListener("heartbeat", onHeartbeat as EventListener);

    source.onopen = () => {
      if (!closed) {
        setStatus("connected");
        setError(null);
      }
    };

    source.onerror = () => {
      if (closed) return;
      if (source.readyState === EventSource.CLOSED) {
        setStatus("offline");
        setError("Live SSE connection closed.");
      } else {
        setStatus("reconnecting");
      }
    };

    return () => {
      closed = true;
      source.removeEventListener("snapshot", onSnapshot as EventListener);
      source.removeEventListener("heartbeat", onHeartbeat as EventListener);
      source.close();
    };
  }, [selectedSlug]);

  // 1-second local clock tick whenever active leases are present so TTL countdown bars stay live.
  const hasActiveClaims = (detail?.activeClaims.length ?? 0) > 0;
  useEffect(() => {
    const intervalMs = hasActiveClaims ? 1000 : 15_000;
    const timer = window.setInterval(() => {
      setNowSecs(Math.floor(Date.now() / 1000));
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [hasActiveClaims]);

  return { status, overview, detail, lastSyncAt, nowSecs, error };
}
