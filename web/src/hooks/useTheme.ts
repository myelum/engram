/**
 * Theme hook supporting automatic `prefers-color-scheme` detection plus manual Dark/Light toggle.
 * Keeps `data-theme` unset when following OS preference so system/browser emulation works natively.
 */

import { useEffect, useState } from "react";

export type ResolvedTheme = "dark" | "light";
type ThemePreference = "system" | ResolvedTheme;

const STORAGE_KEY = "engram-theme";

function readSystemTheme(): ResolvedTheme {
  if (typeof window === "undefined") return "dark";
  return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

function readStoredPreference(): ThemePreference {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === "dark" || raw === "light") return raw;
  } catch {
    // Storage blocked in private contexts.
  }
  return "system";
}

/** Manages dark/light theme preference and updates `<html data-theme>` + `<meta name="theme-color">`. */
export function useTheme(): {
  readonly theme: ResolvedTheme;
  readonly toggleTheme: () => void;
} {
  const [preference, setPreference] = useState<ThemePreference>(readStoredPreference);
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(readSystemTheme);

  const theme: ResolvedTheme = preference === "system" ? systemTheme : preference;

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const onChange = (event: MediaQueryListEvent) => {
      setSystemTheme(event.matches ? "light" : "dark");
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (preference === "system") {
      delete root.dataset.theme;
    } else {
      root.dataset.theme = preference;
    }
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (meta) {
      meta.content = theme === "light" ? "#f2f4fa" : "#07112e";
    }
  }, [preference, theme]);

  function toggleTheme() {
    const next: ResolvedTheme = theme === "dark" ? "light" : "dark";
    setPreference(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Ignore storage failures.
    }
  }

  return { theme, toggleTheme };
}
