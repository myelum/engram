/** The engram product page: the departure board and its demo file, the benchmarks, nav and motion. */

import "@fontsource/space-mono/latin-400.css";
import "@fontsource/space-mono/latin-700.css";
import "@fontsource/space-mono/latin-ext-400.css";
import "@fontsource/space-mono/latin-ext-700.css";
import "./styles/fonts.css";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/header.css";
import "./styles/hero.css";
import "./styles/board.css";
import "./styles/how.css";
import "./styles/results.css";
import "./styles/strip.css";
import "./styles/heat.css";
import "./styles/field.css";
import "./styles/trust.css";
import "./styles/install.css";
import "./styles/footer.css";
import "./styles/motion.css";
import "./styles/texture.css";

import { createBoard } from "./board/brief-board.ts";
import { byId, easeOut } from "./dom.ts";
import { createEditor } from "./hero/editor.ts";
import { RELEASES } from "./lib/content.ts";
import { counter, drawAllForPrint, onFirstView, tween } from "./motion.ts";
import { trackSections } from "./nav.ts";
import { initResults } from "./results/section.ts";
import { initTheme } from "./theme.ts";

const board = createBoard();
const editor = createEditor(board.show);

/** Counts the headline figures up from zero, once, as they come into view. */
function countOnView(): void {
  for (const list of document.querySelectorAll(".figures")) {
    const counts = [...list.querySelectorAll("dd")].map(counter);
    onFirstView(list, {
      wait: () => {
        for (const count of counts) count(0);
      },
      play: () => {
        for (const [i, count] of counts.entries()) {
          count(0);
          tween(1300, (t) => count(easeOut(t)), 300 + i * 200);
        }
      },
    });
  }
}

/** Marks blocks that animate their own bars when first seen. */
function playOnView(): void {
  countOnView();
  const blocks = document.querySelectorAll<HTMLElement>(".shelf, .rail, .fd-grid");
  for (const block of blocks) {
    onFirstView(block, {
      wait: () => {
        block.dataset.motion = "wait";
      },
      play: () => {
        block.dataset.motion = "go";
      },
    });
  }
}

/** The footer's release line: one tile a release, newest last. */
function buildReleases(): void {
  byId("releases").innerHTML = RELEASES.map(
    ({ version, title }, i) => `<li style="--i:${i}"><b>${version}</b><span>${title}</span></li>`,
  ).join("");
}

/** Copies a command, or selects it when the clipboard is closed, and says which happened. */
function bindCopyButtons(): void {
  const status = byId("copied");
  for (const button of document.querySelectorAll<HTMLButtonElement>(".copy")) {
    button.addEventListener("click", async () => {
      const code = button.parentElement?.querySelector("code");
      if (!code) return;
      try {
        await navigator.clipboard.writeText(code.textContent ?? "");
        button.textContent = "Copied";
      } catch {
        window.getSelection()?.selectAllChildren(code);
        button.textContent = "Selected";
      }
      button.dataset.done = "";
      status.textContent = `${button.textContent} ${code.textContent}`;
      window.setTimeout(() => {
        status.textContent = "";
        button.textContent = "Copy";
        delete button.dataset.done;
      }, 1600);
    });
  }
}

buildReleases();
initResults();
bindCopyButtons();
initTheme(() => {});
playOnView();
window.addEventListener("beforeprint", () => drawAllForPrint());
trackSections();
editor.demoAfter(5200);
