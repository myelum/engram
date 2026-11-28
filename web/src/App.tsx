/**
 * Root SPA shell routing `/` (public 4-act showcase) and `/tickets` (Cockpit redirect gateway),
 * mounting the persistent full-bleed Three.js Engram Cortex behind both views.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { EngramCortexCanvas } from "./components/EngramCortexCanvas.tsx";
import { TicketsGateway } from "./components/TicketsGateway.tsx";
import { TopNav } from "./components/TopNav.tsx";
import { useOverview } from "./hooks/useOverview.ts";
import { useReducedMotion } from "./hooks/useReducedMotion.ts";
import { useTheme } from "./hooks/useTheme.ts";
import { createSceneDirector, type SceneDirector } from "./lib/cortex-engine.ts";
import { LandingPage } from "./pages/LandingPage.tsx";

type PublicRoute = "showcase" | "tickets-gateway";

function resolveRoute(pathname: string): PublicRoute {
  return pathname.startsWith("/tickets") ? "tickets-gateway" : "showcase";
}

/** Root Engram public showcase application. */
export function App() {
  const [route, setRoute] = useState<PublicRoute>(() => resolveRoute(window.location.pathname));
  const [staticRenderTick, setStaticRenderTick] = useState(0);
  const directorRef = useRef<SceneDirector>(createSceneDirector());
  const reducedMotion = useReducedMotion();
  const { theme, toggleTheme } = useTheme();
  const { overview, isLive } = useOverview();

  const triggerStaticRender = useCallback(() => {
    setStaticRenderTick((tick) => tick + 1);
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setRoute(resolveRoute(window.location.pathname));
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    directorRef.current.act = route === "tickets-gateway" ? "gateway" : "hero";
    if (reducedMotion) triggerStaticRender();
  }, [route, reducedMotion, triggerStaticRender]);

  function returnHome() {
    window.history.pushState(null, "", "/");
    setRoute("showcase");
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  return (
    <>
      <EngramCortexCanvas
        directorRef={directorRef}
        reducedMotion={reducedMotion}
        staticRenderTick={staticRenderTick}
      />

      <TopNav
        isGateway={route === "tickets-gateway"}
        isLive={isLive}
        theme={theme}
        onToggleTheme={toggleTheme}
        onReturnHome={returnHome}
      />

      {route === "tickets-gateway" ? (
        <TicketsGateway onReturnHome={returnHome} />
      ) : (
        <LandingPage
          overview={overview}
          isLive={isLive}
          directorRef={directorRef}
          reducedMotion={reducedMotion}
          onStaticSceneChange={triggerStaticRender}
        />
      )}
    </>
  );
}
