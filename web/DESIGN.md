# Engram showcase: design direction

One page that explains Engram to a developer who has never heard of it, and proves it with data.

## The idea: an engraved ledger

Engram verifies by bytes: same content, same hash. The site makes that visible.

- **The figure.** A guilloché rosette (the engraved security pattern on banknotes) drawn
  deterministically from a hash. The hero figure is drawn from the live ledger HEAD.
- **The tile.** A 64 × 64 square of 4,096 dots: one default boot packet. It is the unit for every
  token comparison on the page.
- **Heat.** Colour means one thing: how recently a memory was touched. Orange is hot, blue is
  cold.

One persistent WebGL stage sits behind the page. Particles move between formations as the reader
scrolls. The camera zooms and flies; text and charts stay calm and sharp.

## Story order

| # | id | Headline | Stage |
| --- | --- | --- | --- |
| 0 | `top` | Pick up where the last agent stopped. | HEAD figure, engraved on load; scroll dives in |
| 1 | `amnesia` | Every new session starts by reading. | 1 → 11 → 107 tiles, then one lit tile |
| 2 | `ledger` | Nothing it learns is erased. | Fly through snapshot figures A, B, C, R |
| 3 | `engrave` | Change one character. | Figure from the SHA-256 of an editable sentence |
| 4 | `heat` | Memories cool. Rules don’t. | Dial of rings; scroll is time, or set the day by slider |
| 5 | `handoff` | The next session reads one packet. | One tile, filled by packet parts |
| 6 | `trust` | It would rather say less than guess. | Syntax tree; change one byte, re-index |
| 7 | `leases` | A dead agent can’t overwrite a live one. | Lease orbit with fences |
| 8 | `evidence` | Measured, then graded. | Quiet field behind opaque charts |
| 9 | `releases` | Each release engraved one more band. | One disc per release (see Releases) and one empty ring |
| 10 | `start` | Give the next session a memory. | HEAD figure returns |

## Releases

- Releasing means editing `RELEASES` and `PLANNED` in `lib/content.ts`, nothing else.
- `lib/release-columns.ts` derives the row: up to six shipped columns plus the planned one. Past
  six, the older releases fold into the first column and the newest five keep their own.
- Each major starts a new disc; each release in it adds one band. A major with more than six
  shares the same outer edge, so its bands get thinner.
- The older column shows one small disc per folded major, as its last folded release left it.
- Stacked, the older releases are one closed disclosure above the newest.

## Type

- Display: Newsreader, weight 300, optical size 72. Headlines and large numbers.
- Text and UI: Geist.
- Hashes, commands and code only: Geist Mono. Never for decorative labels.
- No all-caps labels, no eyebrow lines above headings, no arrows on buttons.

## Colour

Dark is deep navy with ivory ink. Light is cool white paper with navy ink. All colour is OKLCH
tokens in `styles/tokens.css`. Heat ramp `--heat-0` (blue) through violet to `--heat-5` (orange),
with no green in it. `--accent` is `--heat-5`. `--ok` and `--fail` appear only with a glyph and a
word; `--ok` is the one green. `index.html`, `hooks/useTheme.ts` and `public/favicon.svg` repeat
the ground and ramp as hex.

## Motion

- One orchestrated load moment: the figure is engraved while the headline rises.
- Scroll drives time and camera. Native scroll; no hijacking.
- Headlines reveal once. Cards and paragraphs do not fade up.
- Nothing flashes. Large areas never switch quickly between bright and dark.
- `prefers-reduced-motion`: formations snap, each scene holds one camera pose (`rest` in
  `stage/scenes.ts`), no load animation. Scroll still changes what is shown.

## Data

- Every number comes from `lib/benchmark-data.ts`, `lib/coding-benchmark-data.ts`,
  `lib/release-benchmark-data.ts` (checked against the report by its test) or `/api/overview`.
- Token comparisons use tiles (1 dot = 1 token), zero-based, equal widths.
- Tokens (log scale) against wall time is a scatter, one point per model and arm. Shape encodes
  the model (circle DeepSeek, square Qwen), fill the arm: Engram versions are an ordinal orange
  ramp, baselines neutral. Direct labels; the legend maps the short ones. Each model has its own
  Pareto frontier (long dashes DeepSeek, dots Qwen). Failed runs get a dashed ring and `✕ n/m`.
- Pass counts show `✓` / `✕` and a number.
- Where Engram does not win is stated next to the wins, in the same type size.
- Every chart has a table.

## Stage code

| File | Job |
| --- | --- |
| `stage/stage.ts` | Renderer, frame loop, sizing |
| `stage/timeline.ts` | Which scene is shown; binds and tweens formations |
| `stage/viewpoint.ts` | Camera pose, parallax, fog, labels in space |
| `stage/props.ts` | Engraved line work and token tiles |
| `stage/scenes.ts` | Per scene: camera pose and formation. Start here to change a chapter |
| `stage/availability.ts` | Records that WebGL failed, so chapters draw stills |

## Floor

- 390 px to 1920 px, both themes, keyboard only, 200 % zoom (short windows flow as a document).
- WebGL missing: still SVG figures, tiles and a packet bar; all content stays readable.
- Stacked layout (below 900 px): each release carries its own SVG figure.
- CSP is `script-src 'self'`: no inline scripts, no CDN.

## Deploy warning

The live container bind-mounts `web/dist` and `web/server` from the main checkout. Running
`vite build` in the main checkout publishes at once.
