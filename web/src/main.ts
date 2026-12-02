/** The engram product page: wires the seal demo, the benchmark panels and the motion. */

import "@fontsource-variable/newsreader/opsz.css";
import "@fontsource-variable/geist/wght.css";
import "@fontsource-variable/geist-mono/wght.css";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/hero.css";
import "./styles/sections.css";
import "./styles/results.css";
import "./styles/compare.css";
import "./styles/field.css";
import "./styles/closing.css";
import "./styles/motion.css";
import "./styles/responsive.css";
import "./styles/texture.css";

import { byId, ease, easeOut } from "./dom.ts";
import { CHANGED_HASH, THEN_HASH } from "./hero/demo-source.ts";
import { createEditor } from "./hero/editor.ts";
import { createHeroSeal } from "./hero/seal.ts";
import { RELEASES } from "./lib/content.ts";
import { counter, onFirstView, tween } from "./motion.ts";
import {
  bindFilters,
  buildNotes,
  buildReleaseBars,
  drawBench,
  playBenchOnView,
} from "./results/panel.ts";
import { drawReleaseDisc, drawSmall } from "./seal/figure.ts";
import { initTheme } from "./theme.ts";

const versions = RELEASES.map((r) => r.version);
const seal = createHeroSeal(THEN_HASH);
const editor = createEditor((hash) => seal.morphTo(hash));

/** One of the "How it works" seals; `progress` engraves it part way. */
function drawStepSeal(canvas: HTMLCanvasElement, progress = 1): void {
  const now = canvas.dataset.seal === "now";
  const size = canvas.closest(".pair") ? 60 : 128;
  drawSmall(canvas, size, now ? CHANGED_HASH : THEN_HASH, {
    broken: now,
    sweep: progress * Number(canvas.dataset.sweep ?? 1),
  });
}

const releaseDisc = byId<HTMLCanvasElement>("releases");

/** Every canvas, drawn complete; used at load and when the theme changes. */
function drawStatic(): void {
  drawSmall(byId<HTMLCanvasElement>("mark"), 30, THEN_HASH);
  drawSmall(byId<HTMLCanvasElement>("mini-then"), 56, THEN_HASH);
  drawSmall(byId<HTMLCanvasElement>("mini-now"), 56, editor.hash(), {
    broken: editor.hash() !== THEN_HASH,
  });
  for (const canvas of document.querySelectorAll<HTMLCanvasElement>("[data-seal]"))
    drawStepSeal(canvas);
  drawReleaseDisc(releaseDisc, versions);
}

function countOnView(): void {
  for (const list of document.querySelectorAll(".figures, .speed")) {
    const counts = [...list.querySelectorAll("dd")].map(counter);
    onFirstView(list, {
      wait: () => {
        for (const count of counts) count(0);
      },
      play: () => {
        for (const [i, count] of counts.entries()) {
          tween(1200, (t) => count(easeOut(t)), i * 180);
        }
      },
      inset: "-8%",
    });
  }
}

function engraveStepsOnView(): void {
  const steps = [...document.querySelectorAll<HTMLElement>(".steps li")];
  const across = steps.filter((li) => li.offsetTop === steps[0]?.offsetTop).length || 1;
  steps.forEach((li, i) => {
    const seals = [...li.querySelectorAll<HTMLCanvasElement>("[data-seal]")];
    const sign = li.querySelector<HTMLElement>(".pair span");
    const draw = (share: number) => {
      for (const canvas of seals) drawStepSeal(canvas, share);
      if (sign) sign.style.opacity = String(share);
    };
    onFirstView(li, {
      wait: () => draw(0),
      play: () => tween(1100, (t) => draw(ease(t)), (i % across) * 420),
    });
  });
}

function playOnView(): void {
  countOnView();
  engraveStepsOnView();
  playBenchOnView();
  for (const block of document.querySelectorAll<HTMLElement>("#progress figure, .shelf")) {
    onFirstView(block, {
      wait: () => {
        block.dataset.motion = "wait";
      },
      play: () => {
        block.dataset.motion = "go";
      },
      inset: "-18%",
    });
  }
  onFirstView(releaseDisc, {
    wait: () => drawReleaseDisc(releaseDisc, versions, 0),
    play: () => tween(2100, (t) => drawReleaseDisc(releaseDisc, versions, t)),
    inset: "0px",
  });
}

function redrawOnResize(): void {
  const wrap = document.querySelector(".wrap");
  if (!wrap) return;
  let seen = Math.round(wrap.clientWidth);
  let timer = 0;
  new ResizeObserver(([entry]) => {
    const width = Math.round(entry?.contentRect.width ?? seen);
    if (width === seen) return;
    seen = width;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      seal.draw();
    }, 80);
  }).observe(wrap);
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
      status.textContent = `${button.textContent} ${code.textContent}`;
      window.setTimeout(() => {
        status.textContent = "";
        button.textContent = "Copy";
      }, 1600);
    });
  }
}

buildReleaseBars();
buildNotes();
bindFilters();
bindCopyButtons();
initTheme(() => {
  seal.draw();
  drawStatic();
});
redrawOnResize();
drawStatic();
drawBench();
seal.draw();
playOnView();
seal.start();
editor.demoAfter(4200);
