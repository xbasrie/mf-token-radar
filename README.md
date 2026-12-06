# mf-token-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/xbasrie/mf-token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/xbasrie/mf-token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Token Radar ranks the 40 pre-token protocols on the DefiLlama watchlist — plus 138 early finds below the $50M floor — by the implied value of the token they may one day issue, and gives each one a concrete farm plan with costs and times. The radar-2 model scores every protocol from the snapshot's own figures alone: TVL, seven-day growth, age with no token, and chain breadth. The dashboard is a static page with a sortable, filterable board, a top-10 spotlight, a detail view for every protocol, a live-token view set apart, and a model sandbox that re-ranks the board as you move the weights.

## Run it

```sh
node main.ts --input snapshot.json --output out
```

Node 22.18 or later, standard library only — nothing to install. `main.ts` reads the sealed snapshot, writes the ranked board to `out/board.json`, the dashboard's data to `out/data.js`, copies `dashboard/` and `screenshots/` to `out/`, and writes `out/dossier.json`.

---

<sub>Entered on [make.fun](https://make.fun/?ref=e9vgcr8x&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
