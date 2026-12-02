# Engram showcase: design direction

One page that explains Engram to a developer who has never heard of it, and proves it with data.
The first screen answers three questions without a scroll: what it is, why it matters, and the
numbers. Everything after it is evidence, in the order a sceptical reader asks for it.

## Style: Bauhaus Primary with Brutal Grotesk

- Palette **Bauhaus Primary** from the Styles library, exact tokens in both modes
  (`styles/tokens.css`): chalk cream, mustard sun, signal red, cobalt, ink. Dark is ink with a
  mustard accent; light is chalk cream with a signal-red accent.
- Fonts **Brutal Grotesk**: Archivo (width and weight axes; headlines run condensed at 62–75 %)
  over Space Mono. Self-hosted, Latin and Latin-ext only (`styles/fonts.css`).
- Texture: herringbone twill, a static mask on the board bezels and the footer rule only.
- Shapes: circle, square, triangle in mustard, red and cobalt mark the three headline figures,
  the four stops of "How it works" and the three trust claims. Nothing else is decorated.

## The idea: a departure board for the next session

The hero is a split-flap station board showing the demo brief for the next session: the next
step, a test with the bytes it passed on, a pinned rule and a note. The demo file sits beside it.
Change the file and the test row flips, tile by tile, from HOLDS to RE-RUN, and its bytes flip
to the new hash. That is the product in one gesture: memory that says when it stopped being true.

- The board stays dark in both themes, like a real board. Mustard marks the one row that changed.
- Tiles size from the board's own width (container units): 33 columns on a wide screen; on a
  phone the bytes column steps aside and the tiles grow.
- The board is `aria-hidden`; a hidden sentence and the live verdict under the file say the same.

## Page order

1. Hero: headline, lede and actions; the board and the demo file side by side; the three
   measured figures under the board; what the medians hide beside them, with no click.
2. How it works: four stops on one rail.
3. Results: task keys, every model on the task, the picked model's answer and bars, the table,
   the earlier releases, speed, and every loss.
4. In the field: four measured figures, the projection in a dashed cobalt frame, its limits.
5. Trust: three claims, the briefing shelf, the local-only line.
6. Install: four commands on a board-black plate. The footer is the release line, 1.0 to 1.6.

## Motion

- Once at load: the headline rises word by word, the board flips in row by row, and after five
  seconds the demo types its change and the test row flips. A touched editor skips the demo.
- The board clock flips once a minute. Bars and the rail draw once, the first time they are seen.
- A mustard reading line under the header follows the scroll (scroll-driven, where supported).
- `prefers-reduced-motion`: everything is drawn at once and the demo waits for the reader.
- No full-screen colour change is ever animated. A flap is one small tile.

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

- Everything under the task keys is about one model and one task. Models never share a chart.
- Each model key carries its number: tokens read with engram against its own baseline.
- Three answers come first, in plain words: tokens read, time taken, runs passed.
- Bars share one track per measure; a line marks the baseline, and the part past it is hatched.
- A median at the time limit says so. Every setup shows its runs and how many passed.
- Every chart states its values as text, and a table holds all models of the task.

## Code

| Path | Job |
| --- | --- |
| `main.ts` | Wires everything: board, editor, results, copy keys, release line |
| `board/flap.ts` | Split-flap tiles: a row of tiles that flips forward through the drum |
| `board/brief-board.ts` | The hero board: rows, the arrival cascade, the clock, the test row |
| `hero/` | The demo editor, its verdict and its git blob hash |
| `results/` | Filters, answers, bars, table and release bars |
| `nav.ts` | Marks the header link of the section under the reading line |
| `motion.ts` | Play-once-on-view, tweening and scoped view transitions |
| `styles/` | Fonts and tokens first, then one file per part, motion and texture last |
| `scripts/bench-data.ts` | Reduces the benchmark's runs to the medians the page ships |

## Floor

- 320 px to 1920 px, both themes, keyboard only, 200 % zoom, forced colours.
- No canvas and no WebGL on the page. `chapters/`, `charts/`, `components/`, `hooks/`, `stage/`,
  `seal/`, `App.tsx` and `main.tsx` are older pages that `index.html` no longer loads.
- CSP is `script-src 'self'`: no inline scripts, no CDN. Fonts are bundled.

## Deploy warning

The live container bind-mounts `web/dist` and `web/server` from the main checkout. Running
`vite build` in the main checkout publishes at once.
