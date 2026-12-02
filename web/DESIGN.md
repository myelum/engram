# Engram showcase: design direction

One page that explains Engram to a developer who has never heard of it, and proves it with data.
The first screen answers three questions without a scroll: what it is, why it matters, and the
numbers. Everything after it is evidence, in the order a sceptical reader asks for it.

## Style: Kyoto Dusk with Editorial Precision

Both come from the Styles studio (`/mnt/Sabrent/homelab/styles`, `src/data/`), copied exactly.

- **Palette: Kyoto Dusk** (atmospheric pack): nocturnal indigo glowing toward lantern peach and
  torii ember. It keeps the page's night-and-lantern identity, its light mode is cool white
  (`#F2F4F8`) instead of cream, and the studio built it for developer tools.
- **Fonts: Editorial Precision**: Newsreader display, Geist text, Geist Mono for code. Already
  bundled, so the restyle adds no font bytes.
- **Texture: woven linen** (the palette's own), on framing only: the hero plate, the install plate
  and one thread above the footer. Never behind text, charts, tables or code.
- **Type scale:** the studio's fluid steps (`--step-caption` … `--step-display`).

## The idea: a check over the bytes

Engram verifies by bytes: same content, same hash. The page makes that visible once, in the hero.

- **The plate.** The dusk ramp under linen frames a live demo: a file you can edit, the line
  `engram brief` prints for it, and the check. Change one byte and the check turns to "needs a
  rerun", the two small seals stop matching and the brief line says why.
- **Small seals.** A guilloché figure (the engraved pattern on banknotes) drawn from a git blob
  hash marks the brand, the hero's then/now pair, the four steps and the release disc. The large
  rotating hero seal is gone: it cost a canvas loop at load and said less than the demo.
- **One accent.** Orange marks Engram, what is current and the primary action. Baselines stay
  neutral.
- **Plain claims.** Every chart says what to take from it. Losses sit next to wins.

## Page order

| Section | Job |
| --- | --- |
| Header | Sticky glass bar: brand, How it works, Results, In the field, Install, theme. A reading line along the top edge |
| Hero | Headline, lede, three medians and, under them, what they hide; Install and benchmark buttons; the demo on the plate |
| `#how` | A handoff in four numbered steps, each with its seal |
| `#results` | Task and model filters, the picked model's three answers and bars, table, earlier releases, speed, every loss (two columns), method |
| `#field` | Real sprint telemetry, the labelled projection and what it does not show |
| `#trust` | Three guarantees and "How long a note can stay in the briefing" |
| `#install` | Four commands as one terminal card on a plate, harnesses, what is new |
| Footer | One engraved band per release |

The words are static HTML in `index.html`. Scripts draw the seals, the editor and the benchmark
panels.

## Releases

- Add a release to `RELEASES` in `lib/content.ts`: the footer disc gains a band.
- Update the footer line and the "New in" list in `index.html` by hand.
- A new benchmark round: regenerate its data (see below), add its models and previous version to
  `lib/rounds.ts`, then fix the headline figures and bullets that `page.test.ts` rejects.

## Type

- Display: Newsreader, weight 300. Headlines, step titles and large numbers.
- Text and UI: Geist.
- Hashes, commands and code only: Geist Mono. Never for decorative labels.
- No eyebrow lines above headings, no arrows on buttons. The only capitals are the field band's
  measured and projected tags, which a test requires word for word.

## Colour

All colour is the palette's hex tokens in `styles/tokens.css`; the dark values sit on `:root`,
the light ones under the system preference and under `data-theme="light"`. Text pairs pass AA in
both themes (muted text 5.5:1 or more). The header button stores a choice under `engram-theme`,
and `public/theme-init.js` applies it before first paint. `index.html`, `theme.ts` and
`public/favicon.svg` repeat the ground as hex. A theme switch is instant: never a cross-fade of
the whole page.

## Motion

Only `transform` and `opacity` move. Nothing flashes, and large areas never switch between bright
and dark.

- **Load:** one orchestrated entrance. The headline, lede, numbers and buttons rise in turn, then
  the plate.
- **Demo:** after 4.2 s the file changes once, unless the reader has already touched it.
- **Scroll:** the reading line grows with the page, section openings and step, trust and field
  blocks fade up as they enter (CSS scroll-driven animations, no fill, so unreached blocks print
  and capture whole). Counted numbers, step seals, release bars, benchmark bars, briefing bars and
  the footer disc still play once when first seen.
- **Controls:** buttons and tabs sink slightly when pressed; the current section's nav link gets
  an underline; switching a task or model is a view transition scoped to its panel, so the rest
  of the page stays live.
- `prefers-reduced-motion`: everything is drawn at rest, and the demo waits for the reader.

## Data

- The current round is `lib/round16-data.ts`, medians only, generated from the benchmark's
  `runs.jsonl`: `bun scripts/bench-data.ts <runs.jsonl>`. No session data reaches the site.
- The round before is `lib/release-benchmark-data.ts` (checked against the report by its test);
  the earlier setup is `lib/benchmark-data.ts`. `lib/rounds.ts` joins the two rounds.
- Numbers written into `index.html` are checked against the data by `page.test.ts`; the briefing
  times come from `lib/heat-model.ts`. The answers and most losses are written from the data
  (`results/reading.ts`), so they cannot drift.
- Rounds never mix: each model is compared only with its own runs, in its own round.
- A task's baseline is a fresh start; for Hand over it is the notes file the first agent leaves.
- Medians include failed and timed-out runs. A round that is still running says how far it is.
- Say what a median hides: a model that read more, a setup that passed more, a baseline whose
  typical run hit the time limit.

## Charts

- Everything under the filters is about one model and one task. Models never share a chart.
- Each model button carries its number: tokens read with engram against its own baseline.
- Three answers come first, in plain words: tokens read, time taken, runs passed. Green is
  better and amber worse; the words "less" and "more" say it too.
- Then two charts with the same rows and the same rule: 20 squares are the baseline, fewer is
  better. One counts tokens, one counts time. Side by side, their rows stay level.
- A median at the time limit says so. Every setup shows its runs and how many passed.
- Every chart states its values as text, and a table holds all models of the task.

## Code

| Path | Job |
| --- | --- |
| `main.ts` | Wires everything; redraws the seals on a theme change |
| `nav.ts` | Marks the header link of the section under the reading line |
| `hero/` | The demo editor, its verdict and its git blob hash |
| `seal/figure.ts` | Draws a figure from a hash: layers, rim, small seals, release disc |
| `results/` | Filters, answers, token and time squares, table and release bars |
| `scripts/bench-data.ts` | Reduces the benchmark's runs to the medians the page ships |
| `motion.ts` | Play-once-on-view, tweening and scoped view transitions |
| `styles/` | Tokens first, then one file per part; `responsive.css` last |

## Floor

- 320 px to 1920 px, both themes, keyboard only, 200 % zoom.
- Only 2D canvas and SVG: no WebGL. `chapters/`, `charts/`, `components/`, `hooks/`, `stage/`,
  `App.tsx` and `main.tsx` are an older React and three.js page that `index.html` no longer loads.
- CSP is `script-src 'self'`: no inline scripts, no CDN. Fonts are bundled.

## Deploy warning

The live container bind-mounts `web/dist` and `web/server` from the main checkout. Running
`vite build` in the main checkout publishes at once.
