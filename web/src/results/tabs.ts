/**
 * Keyboard and state for a row of tabs: one tab stop, arrow keys move and select.
 * `focusgroup` would do this natively but ships in few browsers, so a small handler stands in.
 */

/** The tabs a keystroke can reach; a disabled tab is skipped. */
const reachable = (list: Element): HTMLButtonElement[] =>
  [...list.querySelectorAll<HTMLButtonElement>('[role="tab"]')].filter((tab) => !tab.disabled);

/** Marks the tab of `value` as selected, and makes it the only one in the tab order. */
export function selectTab(list: Element, value: string): void {
  for (const tab of list.querySelectorAll<HTMLButtonElement>('[role="tab"]')) {
    const chosen = tab.dataset.value === value;
    tab.setAttribute("aria-selected", String(chosen));
    tab.tabIndex = chosen ? 0 : -1;
  }
}

/** The tab to move to for an arrow, Home or End key, or undefined for any other key. */
function target(tabs: readonly HTMLButtonElement[], from: number, key: string): number | undefined {
  const last = tabs.length - 1;
  if (key === "Home") return 0;
  if (key === "End") return last;
  if (key === "ArrowRight" || key === "ArrowDown") return from >= last ? 0 : from + 1;
  if (key === "ArrowLeft" || key === "ArrowUp") return from <= 0 ? last : from - 1;
  return undefined;
}

/** Calls `pick` with a tab's value on a click, or when an arrow key moves focus onto it. */
export function bindTabs(list: HTMLElement, pick: (value: string) => void): void {
  list.addEventListener("click", (event) => {
    const tab = (event.target as Element).closest<HTMLElement>('[role="tab"]:not(:disabled)');
    const value = tab?.dataset.value;
    if (value) pick(value);
  });
  list.addEventListener("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const tabs = reachable(list);
    const at = tabs.indexOf(document.activeElement as HTMLButtonElement);
    const next = at < 0 ? undefined : target(tabs, at, event.key);
    const tab = next === undefined ? undefined : tabs[next];
    if (!tab?.dataset.value) return;
    event.preventDefault();
    tab.focus();
    pick(tab.dataset.value);
  });
}
