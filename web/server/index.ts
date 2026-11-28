/**
 * Read-only Bun HTTP + SSE server for Engram Showcase & Agent Mission Control.
 * Serves the static Vite bundle alongside live GET/SSE telemetry from local Engram ledgers.
 */

import { existsSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { buildOverview, checkDataDirHealth, readAllProjects } from "./engram-reader.ts";
import { isValidProjectSlug } from "./sanitize.ts";
import type { ProjectDetailPayload, StreamSnapshotEvent } from "./types.ts";

export type ServerConfig = {
  readonly host: string;
  readonly port: number;
  readonly dataDir: string;
  readonly distDir: string;
  readonly pollIntervalMs?: number;
};

type SseSubscriber = {
  readonly id: number;
  readonly projectSlug: string | null;
  readonly controller: ReadableStreamDefaultController<Uint8Array>;
  lastSignature: string;
  lastHeartbeatMs: number;
};

const MAX_SSE_CLIENTS = 100;
const HEARTBEAT_MS = 15_000;
const encoder = new TextEncoder();

const MIME_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
};

const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
};

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...SECURITY_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function encodeSseEvent(event: string, data: unknown): Uint8Array {
  return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function selectDetail(
  details: readonly ProjectDetailPayload[],
  requestedSlug: string | null,
): ProjectDetailPayload | null {
  if (details.length === 0) return null;
  if (!requestedSlug) return details[0] ?? null;
  return details.find((d) => d.project.slug === requestedSlug) ?? details[0] ?? null;
}

function computeStreamSignature(event: StreamSnapshotEvent): string {
  const overviewSig = event.overview.projects.map((p) => `${p.slug}:${p.versionHash}`).join("|");
  const detailSig = event.detail
    ? `${event.detail.project.slug}:${event.detail.versionHash}:${event.detail.activeClaims.length}`
    : "none";
  return `${overviewSig}#${detailSig}`;
}

function resolveStaticAsset(distRoot: string, pathname: string): string | null {
  if (pathname.includes("\0")) return null;
  const decoded = decodeURIComponent(pathname);
  if (decoded.includes("..")) return null;
  const relative = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  const candidate = resolve(distRoot, relative);
  if (!candidate.startsWith(`${distRoot}/`) && candidate !== distRoot) return null;
  if (existsSync(candidate) && statSync(candidate).isFile()) {
    return candidate;
  }
  return null;
}

/** Creates and starts the read-only Engram HTTP & SSE server with clean teardown support. */
export function createEngramServer(config: ServerConfig) {
  const distRoot = resolve(config.distDir);
  const pollIntervalMs = config.pollIntervalMs ?? 1500;
  const subscribers = new Map<number, SseSubscriber>();
  let nextSubId = 1;
  let pollTimer: ReturnType<typeof setInterval> | null = null;

  function broadcastTick(): void {
    if (subscribers.size === 0) return;
    const nowSecs = Math.floor(Date.now() / 1000);
    const nowMs = Date.now();
    const details = readAllProjects(config.dataDir, nowSecs);
    const overview = buildOverview(details, nowSecs);

    for (const [id, sub] of subscribers) {
      const detail = selectDetail(details, sub.projectSlug);
      const payload: StreamSnapshotEvent = { serverTime: nowSecs, overview, detail };
      const sig = computeStreamSignature(payload);
      try {
        if (sig !== sub.lastSignature) {
          sub.lastSignature = sig;
          sub.lastHeartbeatMs = nowMs;
          sub.controller.enqueue(encodeSseEvent("snapshot", payload));
        } else if (nowMs - sub.lastHeartbeatMs >= HEARTBEAT_MS) {
          sub.lastHeartbeatMs = nowMs;
          sub.controller.enqueue(encodeSseEvent("heartbeat", { serverTime: nowSecs }));
        }
      } catch {
        subscribers.delete(id);
      }
    }
    if (subscribers.size === 0 && pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function ensurePoller(): void {
    if (!pollTimer) {
      pollTimer = setInterval(broadcastTick, pollIntervalMs);
    }
  }

  function handleStream(url: URL, signal: AbortSignal): Response {
    if (subscribers.size >= MAX_SSE_CLIENTS) {
      return jsonResponse({ error: "Too many active stream subscribers." }, 503);
    }
    const rawProject = url.searchParams.get("project");
    if (rawProject !== null && rawProject !== "" && !isValidProjectSlug(rawProject)) {
      return jsonResponse({ error: "Invalid project slug." }, 400);
    }
    const projectSlug = rawProject && rawProject.length > 0 ? rawProject : null;
    const subId = nextSubId;
    nextSubId += 1;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const nowSecs = Math.floor(Date.now() / 1000);
        const details = readAllProjects(config.dataDir, nowSecs);
        const overview = buildOverview(details, nowSecs);
        const detail = selectDetail(details, projectSlug);
        const initial: StreamSnapshotEvent = { serverTime: nowSecs, overview, detail };
        const sub: SseSubscriber = {
          id: subId,
          projectSlug,
          controller,
          lastSignature: computeStreamSignature(initial),
          lastHeartbeatMs: Date.now(),
        };
        subscribers.set(subId, sub);
        ensurePoller();
        controller.enqueue(encoder.encode("retry: 2500\n\n"));
        controller.enqueue(encodeSseEvent("snapshot", initial));

        signal.addEventListener("abort", () => {
          subscribers.delete(subId);
          if (subscribers.size === 0 && pollTimer) {
            clearInterval(pollTimer);
            pollTimer = null;
          }
          try {
            controller.close();
          } catch {
            // Stream already closed.
          }
        });
      },
      cancel() {
        subscribers.delete(subId);
        if (subscribers.size === 0 && pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        ...SECURITY_HEADERS,
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  }

  function serveStaticOrSpa(pathname: string, method: string): Response {
    let assetPath: string | null = null;
    try {
      assetPath = resolveStaticAsset(distRoot, pathname);
    } catch {
      return jsonResponse({ error: "Malformed request path." }, 400);
    }

    if (assetPath) {
      const ext = extname(assetPath).toLowerCase();
      const mime = MIME_TYPES[ext] ?? "application/octet-stream";
      const isHashedAsset = assetPath.includes(`${join(distRoot, "assets")}`);
      const headers: Record<string, string> = {
        ...SECURITY_HEADERS,
        "Content-Type": mime,
        "Cache-Control": isHashedAsset ? "public, max-age=31536000, immutable" : "no-cache",
      };
      return method === "HEAD"
        ? new Response(null, { status: 200, headers })
        : new Response(Bun.file(assetPath), { status: 200, headers });
    }

    const hasFileExtension = /\.[a-zA-Z0-9]{1,8}$/.test(pathname);
    if (hasFileExtension) {
      return new Response("Not Found", { status: 404, headers: SECURITY_HEADERS });
    }

    const indexPath = join(distRoot, "index.html");
    if (!existsSync(indexPath)) {
      return new Response("Frontend bundle not built yet.", {
        status: 503,
        headers: SECURITY_HEADERS,
      });
    }
    const headers: Record<string, string> = {
      ...SECURITY_HEADERS,
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-cache",
    };
    return method === "HEAD"
      ? new Response(null, { status: 200, headers })
      : new Response(Bun.file(indexPath), { status: 200, headers });
  }

  const server = Bun.serve({
    hostname: config.host,
    port: config.port,
    maxRequestBodySize: 16 * 1024,
    idleTimeout: 120,
    fetch(request) {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Method Not Allowed", {
          status: 405,
          headers: { ...SECURITY_HEADERS, Allow: "GET, HEAD" },
        });
      }

      const url = new URL(request.url);
      const { pathname } = url;

      if (pathname === "/api/health") {
        const health = checkDataDirHealth(config.dataDir);
        return jsonResponse(
          {
            ok: health.ok,
            projects: health.projectCount,
            serverTime: Math.floor(Date.now() / 1000),
          },
          health.ok ? 200 : 503,
        );
      }

      if (pathname === "/api/overview") {
        const nowSecs = Math.floor(Date.now() / 1000);
        const details = readAllProjects(config.dataDir, nowSecs);
        return jsonResponse(buildOverview(details, nowSecs));
      }

      if (pathname === "/api/projects") {
        const nowSecs = Math.floor(Date.now() / 1000);
        const details = readAllProjects(config.dataDir, nowSecs);
        return jsonResponse({
          serverTime: nowSecs,
          projects: details.map((d) => d.project),
        });
      }

      if (pathname.startsWith("/api/projects/")) {
        const slug = pathname.slice("/api/projects/".length);
        if (!isValidProjectSlug(slug)) {
          return jsonResponse({ error: "Invalid project slug." }, 400);
        }
        const nowSecs = Math.floor(Date.now() / 1000);
        const details = readAllProjects(config.dataDir, nowSecs);
        const found = details.find((d) => d.project.slug === slug);
        if (!found) {
          return jsonResponse({ error: "Project not found." }, 404);
        }
        return jsonResponse(found);
      }

      if (pathname === "/api/stream") {
        if (request.method === "HEAD") {
          return new Response(null, {
            status: 200,
            headers: { ...SECURITY_HEADERS, "Content-Type": "text/event-stream; charset=utf-8" },
          });
        }
        return handleStream(url, request.signal);
      }

      if (pathname.startsWith("/api/")) {
        return jsonResponse({ error: "Unknown API route." }, 404);
      }

      return serveStaticOrSpa(pathname, request.method);
    },
  });

  function shutdown(): void {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    for (const [, sub] of subscribers) {
      try {
        sub.controller.close();
      } catch {
        // Ignore already-closed stream.
      }
    }
    subscribers.clear();
    void server.stop(true);
  }

  return { server, shutdown };
}

if (import.meta.main) {
  const host = process.env.HOST ?? "127.0.0.1";
  const port = Number.parseInt(process.env.PORT ?? "4800", 10);
  const dataDir = process.env.ENGRAM_DATA_DIR ?? "/data/engram";
  const distDir = process.env.DIST ?? resolve(import.meta.dir, "..", "dist");

  if (!Number.isFinite(port) || port < 1 || port > 65535) {
    console.error("Invalid PORT configuration");
    process.exit(1);
  }

  const { server, shutdown } = createEngramServer({ host, port, dataDir, distDir });
  console.info(
    `engram-web listening host=${server.hostname} port=${server.port} data_dir_present=${existsSync(dataDir)}`,
  );

  process.on("SIGTERM", () => {
    shutdown();
    process.exit(0);
  });
  process.on("SIGINT", () => {
    shutdown();
    process.exit(0);
  });
}
