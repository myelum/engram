/** DOM helpers for the results charts: SVG elements, a shared tooltip and container sizing. */

import { moveWithKey, setStop } from "./rove.ts";

const NS = "http://www.w3.org/2000/svg";

type Attrs = Readonly<Record<string, string | number>>;

/** Creates an SVG element with attributes, appended to `parent` when given. */
export function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Attrs,
  parent?: Element,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(NS, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
  parent?.append(node);
  return node;
}

/** Creates an SVG text node; the words go in as text, never as markup. */
export function label(words: string, attrs: Attrs, parent: Element): SVGTextElement {
  const node = svg("text", attrs, parent);
  node.textContent = words;
  return node;
}

/** Creates an HTML element with a class and text. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  words = "",
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (words) node.textContent = words;
  return node;
}

/** Width of `chars` characters of Space Mono at `size` px: every glyph is 0.6 em. */
export const monoWidth = (chars: number, size: number): number => chars * size * 0.6;

/** The lines of a tooltip: a lead value, then quieter details. */
export type Tip = { readonly lead: string; readonly lines: readonly string[] };

/** Fills a tooltip box with text nodes only. */
export function fillTip(box: HTMLElement, tip: Tip): void {
  box.replaceChildren(el("b", "", tip.lead), ...tip.lines.map((line) => el("span", "", line)));
}

/**
 * Shows `box` above the point (`x`, `y`) of `frame`, kept inside the frame's width.
 * The box is absolutely positioned inside `frame`.
 */
export function placeTip(box: HTMLElement, frame: HTMLElement, x: number, y: number): void {
  box.hidden = false;
  const half = box.offsetWidth / 2;
  const left = Math.min(Math.max(x, half + 4), frame.clientWidth - half - 4);
  box.style.left = `${left}px`;
  box.style.top = `${y}px`;
}

/**
 * Marks `node` as a tip target that reads the tip's words as its name. It takes focus but is
 * no tab stop of its own: its chart (`data-cols`) gives one mark the tab stop, see `rove.ts`.
 */
export function tipMark(node: Element, tip: string): void {
  node.setAttribute("data-tip", tip);
  node.setAttribute("tabindex", "-1");
  node.setAttribute("aria-label", tip.split("|").join(", "));
  if (node instanceof SVGElement) node.setAttribute("role", "img");
}

type Mark = HTMLElement | SVGElement;

/** The marks that share `mark`'s chart: the nearest ancestor with `data-cols`, and its marks. */
function chartOf(mark: Element): { chart: HTMLElement; marks: Mark[] } | null {
  const chart = mark.closest<HTMLElement>("[data-cols]");
  return chart && { chart, marks: [...chart.querySelectorAll<Mark>("[data-tip]")] };
}

/**
 * Tooltips for every `[data-tip]` mark inside `root`, on pointer hover and on keyboard focus;
 * lines are split by "|". Escape closes the tip without leaving the mark. A chart's marks are one
 * tab stop: the arrow keys move between them (`data-cols` columns; 1 is a list) and the tip follows.
 */
export function bindTips(root: HTMLElement): void {
  const box = el("div", "rs-tip");
  box.hidden = true;
  box.setAttribute("aria-hidden", "true");
  root.append(box);
  const markOf = (event: Event) => (event.target as Element).closest<Mark>("[data-tip]");
  const open = (mark: Element) => {
    const [lead = "", ...lines] = (mark.getAttribute("data-tip") ?? "").split("|");
    fillTip(box, { lead, lines });
    const at = mark.getBoundingClientRect();
    const frame = root.getBoundingClientRect();
    placeTip(box, root, at.left + at.width / 2 - frame.left, at.top - frame.top - 6);
  };
  root.addEventListener("pointerover", (event) => {
    const mark = markOf(event);
    if (mark) open(mark);
  });
  root.addEventListener("pointerout", (event) => {
    const to = (event.relatedTarget as Element | null)?.closest("[data-tip]");
    if (!to) box.hidden = true;
  });
  root.addEventListener("focusin", (event) => {
    const mark = markOf(event);
    if (!mark) return;
    const chart = chartOf(mark);
    if (chart) setStop(chart.marks, chart.marks.indexOf(mark));
    open(mark);
  });
  root.addEventListener("focusout", (event) => {
    const to = (event.relatedTarget as Element | null)?.closest("[data-tip]");
    if (!to) box.hidden = true;
  });
  root.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      box.hidden = true;
      return;
    }
    const mark = markOf(event);
    const chart = mark && chartOf(mark);
    if (mark && chart) moveWithKey(event, chart.marks, mark, Number(chart.chart.dataset.cols));
  });
}

/** Calls `draw` with the element's width now and whenever it changes by a whole pixel. */
export function onWidth(target: HTMLElement, draw: (width: number) => void): void {
  let last = 0;
  const check = (width: number) => {
    const whole = Math.floor(width);
    if (whole > 0 && whole !== last) {
      last = whole;
      draw(whole);
    }
  };
  check(target.clientWidth);
  new ResizeObserver(([entry]) => check(entry?.contentRect.width ?? 0)).observe(target);
}
