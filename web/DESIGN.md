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
3. Results: three headline tiles, every run as a strip plot, release by release, the win/loss
   grid with its biggest losses in one line, and the method and limits behind one click.
4. In the field: briefing coverage per harness and how claims ended. No savings claim.
5. Trust: three claims, the briefing shelf, the local-only line.
6. Install: four commands on a board-black plate. The footer is the release line, 1.0 to 1.6.

## Motion

- Once at load: the headline rises word by word, the board flips in row by row, and after five
  seconds the demo types its change and the test row flips. A touched editor skips the demo.
- The board clock flips once a minute. Bars and the rail draw once, the first time they are seen.
- The strip plot's runs fall into place left to right once, within 0.4 s; the release bars grow
  from zero once. Picking a model slides each median tick to that model's median.
- A mustard reading line under the header follows the scroll (scroll-driven, where supported).
- `prefers-reduced-motion`: everything is drawn at once and the demo waits for the reader. Print
  draws every chart in full (`motion.css`, a `beforeprint` handler, and `print.test.ts` guards the specificity). A block plays on its first visible pixel, never later, and never goes from drawn to empty: a block already on screen when it is first reported plays without being emptied.
- No full-screen colour change is ever animated. A flap is one small tile.

## Data

- The results ship from `results/bench.generated.ts`, written by `bun scripts/results-data.ts
  <dataset.json>` from the benchmark audit. Only numbers and model, task, setup and release labels
  pass. Set `ENGRAM_BENCH_DATASET` to that file to test the module against it.
- Only the 1.6 round is shown: engram 1.4.0, 1.5.0 and 1.6.0 on the same models, tasks and harness.
  Trap runs and cells of one run (Hy4's hand-over) stay off the charts; the table names them.
- Numbers written into `index.html` are checked against the data by `page.test.ts`; the briefing
  times come from `lib/heat-model.ts`. Tiles, captions, the loss line and the significance note (`gapsLine`) are written from the data; the note's no-script copy in `index.html` is held equal to `gapsLine()` by `page.test.ts`.
- Rounds never mix: each model is compared only with its own runs, in its own round.
- A task's baseline is a fresh start; for Hand over it is the notes file the first agent leaves.
- Medians include failed and timed-out runs. A round that is still running says how far it is.
- Say what a median hides: a model that read more, a setup that passed more, a baseline whose
  typical run hit the time limit.

## Charts

- Plain TypeScript and inline SVG, sized from the frame's width. No chart library.
- Setups keep one colour each: the baseline neutral, the written handoff cobalt, engram releases
  one ordinal ramp, 1.6.0 strongest. Token change is diverging: cobalt fewer, red more, grey middle.
  The chart tokens in `styles/tokens.css` pass the dataviz palette validator in both themes.
- Failed runs are hollow, a one-run cell is hatched, a significant gap says p<.05: never colour alone.
- Words always wear text tokens. Every chart has a table view and states its values as text.
- Each chart is one tab stop (roving tabindex, `results/rove.ts`): the win/loss grid is a `grid` with arrows in 2D, the release bars a list with Up and Down; Home and End jump, Escape hides the tip.

## Code

| Path | Job |
| --- | --- |
| `main.ts` | Wires everything: board, editor, results, copy keys, release line |
| `board/flap.ts` | Split-flap tiles: a row of tiles that flips forward through the drum |
| `board/brief-board.ts` | The hero board: rows, the arrival cascade, the clock, the test row |
| `hero/` | The demo editor, its verdict and its git blob hash |
| `results/` | Tiles, strip plot, release bars, win/loss grid, tables and the field figures |
| `nav.ts` | Marks the header link of the section under the reading line |
| `motion.ts` | Play-once-on-view, tweening and scoped view transitions |
| `styles/` | Fonts and tokens first, then one file per part (`strip.css` the strip plot, `heat.css` release bars and the grid), motion and texture last |
| `scripts/results-data.ts` | Reduces the benchmark audit's dataset to the numbers the page ships |

## Floor

- 320 px to 1920 px, both themes, keyboard only, 200 % zoom, forced colours.
- No canvas and no WebGL on the page. `chapters/`, `charts/`, `components/`, `hooks/`, `stage/`,
  `seal/`, `App.tsx` and `main.tsx` are older pages that `index.html` no longer loads.
- CSP is `script-src 'self'`: no inline scripts, no CDN. Fonts are bundled.

## Deploy warning

The live container bind-mounts `web/dist` and `web/server` from the main checkout. Running
`vite build` in the main checkout publishes at once.
