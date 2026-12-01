# Engram showcase: design direction

One page that explains Engram to a developer who has never heard of it, and proves it with data.

## The idea: a seal over the bytes

Engram verifies by bytes: same content, same hash. The page makes that visible.

- **The seal.** A guilloché figure (the engraved security pattern on banknotes) drawn from a git
  blob hash. In the hero it is drawn from the demo file the reader can edit: change one byte and
  the figure morphs and its rim breaks, while the check turns to "needs a rerun".
- **One accent.** Orange marks Engram and what is current. Baselines stay neutral.
- **Plain claims.** Every chart says what to take from it. Losses sit next to wins.

## Page order

| Section | Job |
| --- | --- |
| Hero | Headline, the seal, the editable demo file and its verdict |
| Figures | Three headline numbers against starting from scratch |
| `#how` | A handoff in four steps, each with its seal |
| `#results` | Task and model filters, takeaway, token squares, scatter, table, earlier releases, speed, losses, method |
| `#trust` | Three guarantees and "How long a note can stay in the briefing" |
| `#install` | Four commands, harnesses, what is new |
| Footer | One engraved band per release |

The words are static HTML in `index.html`. Scripts draw the seals, the editor and the benchmark
panels.

## Releases

- Add a release to `RELEASES` in `lib/content.ts`: the footer disc gains a band.
- Update the footer line and the "New in" list in `index.html` by hand.
- A new benchmark round: regenerate its data (see below), add its models and previous version to
  `lib/rounds.ts`, then fix the headline figures and bullets that `page.test.ts` rejects.

## Type

- Display: Newsreader, weight 300. Headlines and large numbers.
- Text and UI: Geist.
- Hashes, commands and code only: Geist Mono. Never for decorative labels.
- No all-caps labels, no eyebrow lines above headings, no arrows on buttons.

## Colour

Dark is deep navy with ivory ink. Light is cool white paper with navy ink. All colour is OKLCH
tokens in `styles/tokens.css`; the dark values sit on `:root`, the light ones under the system
preference and under `data-theme="light"`. The header button stores a choice under `engram-theme`,
and `public/theme-init.js` applies it before first paint. `index.html`, `theme.ts` and
`public/favicon.svg` repeat the ground as hex.

## Motion

- On load the hero seal is engraved. Its layers then turn slowly and lean towards a mouse.
- After 4.2 s the demo file changes once, unless the reader has already touched it.
- Each other block plays once, when first seen: counted numbers, engraved step seals, token
  squares, scatter points, release bars, the briefing bars and the footer disc.
- Nothing flashes. Large areas never switch quickly between bright and dark.
- `prefers-reduced-motion`: everything is drawn at rest, and the demo waits for the reader.

## Data

- The current round is `lib/round16-data.ts`, medians only, generated from the benchmark's
  `runs.jsonl`: `bun scripts/bench-data.ts <runs.jsonl>`. No session data reaches the site.
- The round before is `lib/release-benchmark-data.ts` (checked against the report by its test);
  the earlier setup is `lib/benchmark-data.ts`. `lib/rounds.ts` joins the two rounds.
- Numbers written into `index.html` are checked against the data by `page.test.ts`; the briefing
  times come from `lib/heat-model.ts`. The takeaway, verdicts and most losses are written from the
  data (`results/reading.ts`), so they cannot drift.
- Rounds never mix: each model is compared only with its own runs, in its own round.
- A task's baseline is a fresh start; for Hand over it is the notes file the first agent leaves.
- Medians include failed and timed-out runs. A round that is still running says how far it is.
- Say what a median hides: a model that read more, a setup that passed more, a baseline whose
  typical run hit the time limit.

## Charts

- Left: the picked model's setups as squares. Twenty squares are what the baseline reads. They
  fill at one pace, so the cheapest setup stops first.
- Right: every model's newest engram (filled) and written handoff (outline) as shares of its own
  baseline, prompt tokens across and wall time up, log axes. Circle is the current round, diamond
  the one before. Lower left is better; the shaded corner says so.
- The picked model is larger, named first, and a dashed line joins its handoff to its engram.
- Points are buttons: a click, Enter or Space picks the model, and focus stays on the point.
- A name is drawn only where it touches its own point and covers no other. The picked model is
  always named; picking any other point names it.
- Colour is never the only signal: shape marks the round, fill the setup, words the model.
- Every chart has a table or states its values as text.

## Code

| Path | Job |
| --- | --- |
| `main.ts` | Wires everything; redraws on theme and width changes |
| `hero/` | The seal in the hero, the editor and its git blob hash |
| `seal/figure.ts` | Draws a figure from a hash: layers, rim, small seals, release disc |
| `results/` | Filters, takeaway, token squares, scatter, table and release bars |
| `scripts/bench-data.ts` | Reduces the benchmark's runs to the medians the page ships |
| `motion.ts` | Play-once-on-view and tweening |
| `styles/` | Tokens first, then one file per part; `responsive.css` last |

## Floor

- 320 px to 1920 px, both themes, keyboard only, 200 % zoom.
- Only 2D canvas and SVG: no WebGL.
- CSP is `script-src 'self'`: no inline scripts, no CDN. Fonts are bundled.

## Deploy warning

The live container bind-mounts `web/dist` and `web/server` from the main checkout. Running
`vite build` in the main checkout publishes at once.
