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
| `#results` | Filters, token squares, scatter, table, earlier releases, speed, losses, method |
| `#trust` | Three guarantees and "How long a note can stay in the briefing" |
| `#install` | Four commands, harnesses, what is new |
| Footer | One engraved band per release |

The words are static HTML in `index.html`. Scripts draw the seals, the editor and the benchmark
panels.

## Releases

- Add a release to `RELEASES` in `lib/content.ts`: the footer disc gains a band.
- Update the footer line and the "New in" list in `index.html` by hand.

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

- Charts and tables come from `lib/release-benchmark-data.ts` (checked against the report by its
  test) and `lib/benchmark-data.ts`.
- Numbers written into `index.html` are checked against the data by `page.test.ts`; the briefing
  times come from `lib/heat-model.ts`.
- Token squares share one unit per task and fill at one pace, so the cheapest arm stops first.
- Tokens (log scale) against wall time is a scatter, one point per model and arm. Shape encodes
  the model (circle DeepSeek, square Qwen), colour the arm. Each model has its own best
  trade-off line (long dashes DeepSeek, dots Qwen). A failed run adds a dashed ring.
- Every chart has a table or states its values as text.

## Code

| Path | Job |
| --- | --- |
| `main.ts` | Wires everything; redraws on theme and width changes |
| `hero/` | The seal in the hero, the editor and its git blob hash |
| `seal/figure.ts` | Draws a figure from a hash: layers, rim, small seals, release disc |
| `results/` | Filters, token squares, scatter, table and release bars |
| `motion.ts` | Play-once-on-view and tweening |
| `styles/` | Tokens first, then one file per part; `responsive.css` last |

## Floor

- 320 px to 1920 px, both themes, keyboard only, 200 % zoom.
- Only 2D canvas and SVG: no WebGL.
- CSP is `script-src 'self'`: no inline scripts, no CDN. Fonts are bundled.

## Deploy warning

The live container bind-mounts `web/dist` and `web/server` from the main checkout. Running
`vite build` in the main checkout publishes at once.
