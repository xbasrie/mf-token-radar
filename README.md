# Token Radar — radar-3 model

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/xbasrie/mf-token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/xbasrie/mf-token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A radar for pre-token protocols: it ranks the 40 protocols on the
DefiLlama watchlist, plus 138 early finds below the fifty-million
floor, by the implied value of the token each one may issue one day.
Every row also carries a concrete farm plan with costs and times.

## How the ranking works

The radar-3 model scores each protocol from the snapshot's own
figures alone — nothing is hardcoded by name:

- **Size (40%)** — TVL on a log scale, from five million dollars up.
- **Growth (25%)** — TVL change over seven days, centred on flat.
- **Age (20%)** — days since DefiLlama began tracking it, with
  diminishing returns after about three years.
- **Breadth (15%)** — how many chains carry its TVL.

The score runs 0 to 100 and lands in a band: APEX (80+), STRONG
(65+), WATCH (50+), EARLY (35+) or SEED. The implied value is the
protocol's TVL times a multiple that grows with the square of the
score, from five cents per TVL dollar up to sixty. Ranks follow the
implied value, so rank 1 is the board's most valuable claim.

A protocol is said to *record no token*, never to have none — the
snapshot is DefiLlama's record, not proof. The ranked board itself
is pre-token only; twelve live-token protocols ride along in the
dashboard's data for the live view, set apart from the board — farm
what they ship next, not the token that already trades.

## Running it

Needs Node 22.18 or newer and nothing else to install: the program
uses only the standard library.

```sh
node main.ts --output out --input snapshot.json
```

With no flags it reads `/input/snapshot.json` and writes `/output`.
The run writes the ranked board to `board.json`, the dashboard's
data to `data.js`, copies `dashboard/` and `screenshots/` over, and
writes `dossier.json` with the library the kit ships.

## What lands in the output

- `board.json` — 178 rows with slug, name, rank, implied value in
  whole dollars, farm steps, score, band, TVL, growth, chains and
  flags. Ranks run 1 to 178 and implied values never rise with rank.
- `data.js` — the same board as a script the page loads, plus the
  model weights so the sandbox can re-score in the browser.
- `dashboard/` — the static page: sortable and filterable board,
  top-10 spotlight, detail view per protocol, live-token view, and a
  model sandbox that re-ranks the board as you move the weights.
- `screenshots/` — three captures of the page: the board, a detail
  view and a filtered view.
- `dossier.json` — the make.fun dossier for the run.

## The dashboard

Open `dashboard/index.html` with the generated `data.js` beside it
(the run puts both in the output folder). Search, filter by chain or
category, tick watchlist-only or live-token-only, sort by any column,
or click a row for its farm plan. Deep links work too: `#/p/<slug>`
opens a protocol, `#/watchlist` and `#/live` set the matching
filter. Press `/` to jump to search and `Esc` to close the detail.

The sandbox sliders re-score every row from its raw figures under
your weights and re-rank the board in place; resetting restores the
shipped order. It never writes anything — it is a way to argue with
the model, not to change the board.

## Farm plans

Each row carries five to seven steps: set up a funded wallet, do the
protocol's core action once, repeat it weekly, track the position,
use a second chain where the protocol runs on one, and tidy up
before any launch. Steps name chains, amounts, gas costs and times
because a plan without them is a slogan.

## Layout

- `main.ts` — entrypoint: flags, validation, writing the outputs.
- `lib/model.ts` — the radar-3 model: signals, scoring, implied
  value, board selection, farm plans.
- `vendor/makefun-board.ts` — the kit's dossier library, shipped
  unchanged.
- `dashboard/` — the page: markup, styles and behaviour.
- `screenshots/` — the three captures the dossier carries.

The code is MIT licensed; see LICENSE.

## Checking the run

After a run, the board can be checked without any extra tooling:
open `board.json` and confirm the ranks run 1 to 178, the implied
values never rise, every watchlist slug appears, and each row's farm
steps number between three and twelve. The program itself performs
these checks before it writes anything, and refuses to write a board
that fails them. It also re-scores the board from the rows' raw
figures and refuses to continue if the sandbox maths disagrees with
the shipped order.
