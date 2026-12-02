/** The header's page links: marks the link of the section the reader is in with `aria-current`. */

/** Marks the link of the section under the reading line, and no link between sections. */
export function trackSections(): void {
  if (!("IntersectionObserver" in window)) return;
  const links = new Map<Element, HTMLAnchorElement>();
  for (const link of document.querySelectorAll<HTMLAnchorElement>('nav a[href^="#"]')) {
    const section = document.getElementById(link.hash.slice(1));
    if (section) links.set(section, link);
  }
  const mark = (current: Element | undefined) => {
    for (const [section, link] of links) {
      if (section === current) link.setAttribute("aria-current", "true");
      else link.removeAttribute("aria-current");
    }
  };
  // The reading line is a thin band a third of the way down the viewport.
  const observer = new IntersectionObserver(() => mark(crossing(links.keys())), {
    rootMargin: "-33% 0px -66% 0px",
  });
  for (const section of links.keys()) observer.observe(section);
}

/** The linked section that crosses the reading line, if any. */
function crossing(sections: Iterable<Element>): Element | undefined {
  const line = window.innerHeight / 3;
  for (const section of sections) {
    const { top, bottom } = section.getBoundingClientRect();
    if (top <= line && bottom > line) return section;
  }
  return undefined;
}
