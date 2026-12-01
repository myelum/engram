/** The large hero seal: engraved on load, morphs when the hash changes, leans with the pointer. */

import { byId, clamp, ease, fit, reducedMotion } from "../dom.ts";
import { drawRim, figureOf, readInk, strokeLayer } from "../seal/figure.ts";

/** What the page can ask of the hero seal. */
export type HeroSeal = {
  /** Redraws at the current size and theme. */
  readonly draw: () => void;
  /** Starts the load engraving. */
  readonly start: () => void;
  /** Turns the figure into the one for `hash`. */
  readonly morphTo: (hash: string) => void;
};

/** The hero seal of the file whose hash is `initial`. */
export function createHeroSeal(initial: string): HeroSeal {
  const box = byId("seal");
  const canvases = [0, 1, 2, 3].map((k) => byId<HTMLCanvasElement>(`l${k}`));
  const rim = byId<HTMLCanvasElement>("rim");
  const state = {
    from: initial,
    to: initial,
    t: 1,
    brokenFrom: 0,
    brokenTo: 0,
    engrave: reducedMotion.matches ? 1 : 0,
  };
  const broken = () => state.brokenFrom + (state.brokenTo - state.brokenFrom) * ease(state.t);

  function draw() {
    const size = box.clientWidth;
    if (!size) return;
    const ink = readInk();
    const mix = ease(state.t);
    const from = figureOf(state.from);
    const to = figureOf(state.to);
    canvases.forEach((canvas, layer) => {
      const ctx = fit(canvas, size);
      ctx.globalCompositeOperation = ink.mode;
      const stroke = { size, layer, from, to, mix };
      if (state.engrave < 1) {
        strokeLayer(ctx, ink, { ...stroke, sweep: 1, strength: 0.13 });
        strokeLayer(ctx, ink, {
          ...stroke,
          sweep: ease(clamp(state.engrave * 1.45 - layer * 0.15)),
          strength: ink.alpha,
        });
      } else strokeLayer(ctx, ink, { ...stroke, sweep: 1, strength: ink.alpha });
    });
    drawRim(fit(rim, size), ink, size, broken());
  }

  let raf = 0;
  let last = 0;
  function frame(now: number) {
    raf = 0;
    const dt = last ? Math.min(60, now - last) : 16;
    last = now;
    state.engrave = Math.min(1, state.engrave + dt / 2100);
    state.t = Math.min(1, state.t + dt / 1000);
    draw();
    if (state.engrave < 1 || state.t < 1) raf = requestAnimationFrame(frame);
    else last = 0;
  }
  const kick = () => {
    if (!raf) raf = requestAnimationFrame(frame);
  };

  function morphTo(hash: string) {
    if (hash === state.to) return;
    state.brokenFrom = broken();
    state.from = state.t < 0.5 ? state.from : state.to;
    state.to = hash;
    state.brokenTo = hash === initial ? 0 : 1;
    state.t = reducedMotion.matches ? 1 : 0;
    if (reducedMotion.matches) draw();
    else kick();
  }

  if (!reducedMotion.matches && window.matchMedia("(pointer: fine)").matches) {
    box.closest(".hero")?.addEventListener("pointermove", (event) => {
      const { clientX, clientY } = event as PointerEvent;
      const r = box.getBoundingClientRect();
      box.style.setProperty(
        "--px",
        clamp((clientX - r.left - r.width / 2) / r.width, -1, 1).toFixed(3),
      );
      box.style.setProperty(
        "--py",
        clamp((clientY - r.top - r.height / 2) / r.height, -1, 1).toFixed(3),
      );
    });
  }

  return { draw, start: () => !reducedMotion.matches && kick(), morphTo };
}
