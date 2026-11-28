/**
 * Root SPA application managing client-side navigation (`/` and `/tickets`) and the
 * persistent live SSE stream shared across pages.
 */

import { useEffect, useState } from "react";
import { type AppRoute, TopNav } from "./components/TopNav.tsx";
import { useEngramStream } from "./hooks/useEngramStream.ts";
import { LandingPage } from "./pages/LandingPage.tsx";
import { MissionControlPage } from "./pages/MissionControlPage.tsx";

function resolveRoute(pathname: string): AppRoute {
  return pathname.startsWith("/tickets") ? "tickets" : "landing";
}

function readInitialProjectSlug(): string | null {
  const params = new URLSearchParams(window.location.search);
  const raw = params.get("project");
  return raw && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(raw) ? raw : null;
}

export function App() {
  const [route, setRoute] = useState<AppRoute>(() => resolveRoute(window.location.pathname));
  const [selectedProject, setSelectedProject] = useState<string | null>(readInitialProjectSlug);
  const stream = useEngramStream(selectedProject);

  useEffect(() => {
    const onPopState = () => {
      setRoute(resolveRoute(window.location.pathname));
      setSelectedProject(readInitialProjectSlug());
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  function navigateTo(next: AppRoute) {
    const targetPath =
      next === "tickets"
        ? selectedProject
          ? `/tickets?project=${encodeURIComponent(selectedProject)}`
          : "/tickets"
        : "/";
    window.history.pushState(null, "", targetPath);
    setRoute(next);
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function handleSelectProject(slug: string) {
    setSelectedProject(slug);
    if (route === "tickets") {
      window.history.replaceState(null, "", `/tickets?project=${encodeURIComponent(slug)}`);
    }
  }

  return (
    <>
      <TopNav
        route={route}
        onNavigate={navigateTo}
        connectionState={stream.status}
        lastSyncAt={stream.lastSyncAt}
        activeAgentsCount={stream.overview?.totals.activeClaims ?? 0}
      />
      {route === "landing" ? (
        <LandingPage
          overview={stream.overview}
          onOpenMissionControl={() => navigateTo("tickets")}
        />
      ) : (
        <MissionControlPage
          overview={stream.overview}
          detail={stream.detail}
          nowSecs={stream.nowSecs}
          error={stream.error}
          onSelectProject={handleSelectProject}
        />
      )}
    </>
  );
}
