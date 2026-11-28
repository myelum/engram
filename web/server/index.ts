/**
 * Read-only Bun HTTP server for Engram's public product showcase (`engram.erzago.duckdns.org`).
 * Serves the static Vite bundle alongside strictly safe aggregate telemetry (`/api/overview`,
 * `/api/health`). Private Mission Control lives in Cockpit (`cockpit.erzago.duckdns.org/#engram`).
 */

import { existsSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { checkDataDirHealth, readPublicOverview } from "./engram-reader.ts";

export type ServerConfig = {
  readonly host: string;
  readonly port: number;
  readonly dataDir: string;
  readonly distDir: string;
};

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

/** Creates and starts the read-only public Engram showcase HTTP server. */
export function createEngramServer(config: ServerConfig) {
  const distRoot = resolve(config.distDir);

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
    idleTimeout: 60,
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
        return jsonResponse(readPublicOverview(config.dataDir, nowSecs));
      }

      if (pathname.startsWith("/api/")) {
        return jsonResponse({ error: "Unknown API route." }, 404);
      }

      return serveStaticOrSpa(pathname, request.method);
    },
  });

  function shutdown(): void {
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
