/**
 * The overview strip: every model's change in tokens read and its passed runs on the picked task,
 * as one tab per model. A bar leaves the centre to the left when the model read less, to the right
 * when it read more, so the losses stand beside the wins.
 */

import { MODEL_RUNS, type SuiteId } from "../lib/rounds.ts";
import { baseline, modelByKey, type View } from "./data.ts";
import { delta, passTone, type Tone } from "./reading.ts";
import { swing } from "./shares.ts";

/** One empty tab per model; `drawGlance` fills them for the picked task. */
export function buildGlance(): void {
  const list = document.querySelector('[data-filter="model"]');
  if (!list) return;
  list.innerHTML = MODEL_RUNS.map((model) => {
    const round = model.version === "1.5.0" ? " <small>1.5</small>" : "";
    return `<button type="button" role="tab" id="model-${model.key}" aria-controls="model-panel" data-value="${model.key}" aria-selected="false" tabindex="-1"><span class="nm">${model.short}${round}</span><span class="swing" aria-hidden="true"><i></i></span><b></b><small class="pass"></small></button>`;
  }).join("");
}

/** Screen-reader context for the ▲/▼ glyph: which way the passed runs moved against the baseline. */
function passNote(tone: Tone, suite: SuiteId): string {
  if (tone === "same") return "";
  const { own } = baseline(suite);
  return `<span class="vh">, ${tone === "better" ? "more" : "fewer"} than the ${own}</span>`;
}

/** Writes each model's token change and pass count for the task; greys out a model without runs. */
export function drawGlance(view: View): void {
  const tabs = document.querySelectorAll<HTMLButtonElement>('[data-filter="model"] [role="tab"]');
  for (const tab of tabs) {
    const { engram, scratch } = modelByKey(tab.dataset.value ?? "").suites[view.suite] ?? {};
    const found = engram && scratch ? delta(engram, scratch) : undefined;
    const value = tab.querySelector("b") as HTMLElement;
    const pass = tab.querySelector(".pass") as HTMLElement;
    const bar = tab.querySelector("i") as HTMLElement;
    value.textContent = found?.text ?? "—";
    value.dataset.tone = found?.tone ?? "same";
    const passes = engram && scratch ? passTone(engram, scratch) : "same";
    pass.innerHTML =
      engram && scratch
        ? `${engram.passed}/${engram.runs} passed${passNote(passes, view.suite)}`
        : "too few runs";
    pass.dataset.tone = passes;
    bar.dataset.tone = found?.tone ?? "same";
    // A change inside the margin draws no bar, so it never leans to the "read more" side.
    const drawn = engram && scratch && found?.tone !== "same";
    bar.style.setProperty("--w", String(drawn ? swing(engram.tokens / scratch.tokens) : 0));
    tab.disabled = !found;
  }
}
