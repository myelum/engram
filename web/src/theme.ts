/**
 * The header's light/dark button. `data-theme` stays unset while the page follows the system;
 * `public/theme-init.js` applies a saved choice before first paint.
 */

import { byId } from "./dom.ts";

const STORAGE_KEY = "engram-theme";
/** The page ground of each theme, as the browser chrome takes it. */
const CHROME = { dark: "#141519", light: "#f3ebdc" } as const;
const light = window.matchMedia("(prefers-color-scheme: light)");

type Theme = "dark" | "light";

function resolved(): Theme {
  const chosen = document.documentElement.dataset.theme;
  if (chosen === "dark" || chosen === "light") return chosen;
  return light.matches ? "light" : "dark";
}

function sync(button: HTMLElement): void {
  const next: Theme = resolved() === "dark" ? "light" : "dark";
  button.setAttribute("aria-label", `Switch to ${next} theme`);
  button.title = `Switch to ${next} theme`;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) meta.content = CHROME[resolved()];
}

/** Wires the button and calls `redraw` whenever the colours change. */
export function initTheme(redraw: () => void): void {
  const button = byId<HTMLButtonElement>("theme");
  button.addEventListener("click", () => {
    const next: Theme = resolved() === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Storage can be blocked; the choice then lasts for this visit.
    }
  });
  const changed = () => {
    sync(button);
    redraw();
  };
  light.addEventListener("change", changed);
  new MutationObserver(changed).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  sync(button);
}
