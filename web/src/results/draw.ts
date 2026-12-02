/** DOM helpers for the results charts: SVG elements, a shared tooltip and container sizing. */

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

/** Hover tooltips for every `[data-tip]` mark inside `root`; lines are split by "|". */
export function bindTips(root: HTMLElement): void {
  const box = el("div", "rs-tip");
  box.hidden = true;
  box.setAttribute("aria-hidden", "true");
  root.append(box);
  root.addEventListener("pointerover", (event) => {
    const mark = (event.target as Element).closest<Element>("[data-tip]");
    if (!mark) return;
    const [lead = "", ...lines] = (mark.getAttribute("data-tip") ?? "").split("|");
    fillTip(box, { lead, lines });
    const at = mark.getBoundingClientRect();
    const frame = root.getBoundingClientRect();
    placeTip(box, root, at.left + at.width / 2 - frame.left, at.top - frame.top - 6);
  });
  root.addEventListener("pointerout", (event) => {
    const to = (event.relatedTarget as Element | null)?.closest("[data-tip]");
    if (!to) box.hidden = true;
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
