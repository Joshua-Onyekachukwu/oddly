# ODDLY — Multi-Market Expansion Roadmap

**Date:** 2026-12 · Companion to `ODDLY-MARKET-INVENTORY.md` + `ODDLY-MARKET-DATA-REQUIREMENTS.md`

Phased by: data already in hand → cheap/free data → paid/thin markets.

---

## Phase 0 — NOW (zero new data; code only)

Everything below is **derivable from the existing Poisson/Dixon-Coles score grid** already computed in production (`worker/models/market-goals.js` `scoreGrid`, `worker/models/market-dixon-coles.js` `scoreGridDC`/`probsFromGrid`). No new providers, no migrations beyond prediction rows.

| Market | Work required | Complexity |
|---|---|---|
| **Correct score** | Aggregate `grid[i][j]` → `CS_{i}_{j}` probs; calibrate on 27k finished fixtures (walk-forward harness exists: `scripts/eval-walk-forward-replay.js`) | Low-Med (calibration is the work) |
| **Odd/even total goals** | `totalDist` parity sum; odds via Odds API `odd_even` (verified 3–5 books incl. Pinnacle) | **Low — easiest win** |
| **Team totals (all lines)** | Grid marginals; already partially emitted (`HomeGoals_*`/`AwayGoals_*`); extend to lines 0.5–4.5 | Low |
| **Clean sheet / win-to-nil** | Grid zeros marginals; **no odds feed** → ship as informational/pick'em or pair with `team_totals Under 0.5` | Low |
| **Goal margins ("win by N")** | Margin distribution from grid; odds rarely posted → low commercial value | Low |
| **"To score 2+/3+" team goals** | Grid tail sums | Low |
| **Extended O/U lines** (0.5–6.5, Asian quarters) | Grid supports any line; odds via `totals`/`alternate_totals` | Low |

**Odds acquisition note:** bulk `/odds` gives `h2h,spreads,totals` cheaply (6 credits/sport/region-pair). For `odd_even`, `correct_score`, `btts`, `double_chance` you must call `/events/{eventId}/odds` **per fixture** — budget carefully (free tier = 500 req/month; currently ~213 remaining after audit). Recommend: snapshot `h2h,spreads,totals,btts,double_chance,odd_even` for top-N fixtures only, or accept ~1 credit per market per region per fixture.

**Deliverables:** new market keys in `meta-ensemble.allMarkets` + `market-dixon-coles.toMarketsMap`, settlement logic in `worker/settle-predictions.js`, market-odds join keys in `worker/betting-agent.js` `MARKETS` map.

## Phase 1 — NEXT (cheap/free data; small ingest + model work)

### 1a. Half-time markets — highest-value expansion
- **Data gap:** zero HT scores in DB. Fix: run/fix `scripts/scrape-football-data.js` → `match_stats.ht_home_goals/ht_away_goals/ht_result` (football-data.co.uk CSVs, free, ~20 leagues, back to 1993). Table exists but is empty — likely a script bug or it was never run to completion; investigate `scripts/collect-football-data.js` too.
- **Model:** learn league-specific 1H/2H goal-split ratio (empirically ~44/56) + build HT score grid with λ_1H; derive 1X2_h1, O/U_h1, BTTS_h1, DC_h1, CS_h1, odd_even_h1, team_totals_h1. Optionally a 9×9 HT→FT transition matrix for HT/FT.
- **Odds:** all verified on Odds API event endpoint (`h2h_h1` 5 books, `totals_h1` 4–7, `btts_h1` 4, `halftime_fulltime` 6, `double_chance_h1` 4, `correct_score_h1` 4, `odd_even_h1` 2). Thin but real — prioritize Pinnacle/best-price books.

### 1b. Corners
- **Data:** football-data.co.uk `HC`/`AC` columns (same CSV run as 1a — one ingest fills HT + corners + cards + shots). StatsBomb `Pass/Corner` events as secondary source for comps CSVs miss (UCL etc.).
- **Model:** Poisson/NegBin on corner counts — team corner-for/against EWMA + home advantage + referee tendency (once referee stats built). Mirrors the goals model architecture.
- **Odds:** verified — `alternate_totals_corners` 12 books incl. Pinnacle, `corners_1x2` 6, `alternate_team_totals_corners` 7, `alternate_spreads_corners` 3.

### 1c. Cards / bookings
- **Data:** football-data.co.uk `HY/AY/HR/AR` + `Referee` (build `team_referee_stats` — table exists, empty). Player-level card history already in `player_appearances` for ~22 comps.
- **Model:** team card-rate model heavily referee-driven; start with league+team rates, add referee tilt after ~1 season of aggregated history.
- **Odds:** verified — `alternate_totals_cards` 7 books incl. Pinnacle, `alternate_spreads_cards` 2, player card props 6/2 books.

### 1d. Odds pipeline upgrade (enables all of the above)
- Extend `scripts/fetch-live-odds.js` / `fetch-odds-v2.js` to call `/events/{id}/odds` for the extra markets on a **rotating fixture subset** (respect 500/month quota). Store new market keys in `odds_snapshots.market` (schema is free-text — no migration needed).

## Phase 2 — LATER (real but constrained)

| Market | Blocker | Path |
|---|---|---|
| **Player props** (shots/SOT/assists/goalscorer/cards) | Odds API props limited to EPL/L1/Bundesliga/Serie A/La Liga/MLS, US books only; our player data misses Bundesliga/Eredivisie/Primeira/Belgium/Turkey/Championship | Build per-player Poisson rates from `player_appearances` (113k rows) + `predicted-lineups`; start with anytime-goalscorer & shots O/U on the 6 covered leagues. API-Football `/odds` may widen book coverage — verify when daily quota resets |
| **Team totals deep lines** | Only 1 bookmaker via Odds API | Accept sparse coverage or test API-Football paid ($16/mo) bookmaker bets for team totals |
| **DNB odds** | Odds API doesn't offer `draw_no_bet` for soccer | Keep model DNB as informational; price ≈ derived from h2h anyway |
| **HT/FT** | Needs Phase 1a HT model + transition matrix | After 1a |
| **Correct score at scale** | Odds exist (5 books) but longshot pricing is noisy; quota cost per fixture high | Ship Phase 0 model first, sample odds on top fixtures |
| **Outrights / futures** | `outrights` works on Odds API | Tournament Monte-Carlo over our fixtures table — feasible, low priority |
| **to_qualify, win-both-halves, highest-scoring-half** | No odds source found | Skip unless a bookmaker feed appears |

## Phase 3 — BLOCKED (do not schedule)

- **In-play / live markets** — no live data feed in stack; would need a live-score/xG provider (paid) + Odds API has no in-play endpoint; API-Football in-play needs paid plan.
- **Historical odds backtesting at scale** — Odds API `/v4/historical` is paid-only; football-data.co.uk closing 1X2 odds (B365/Pinnacle columns) are the free substitute for 1X2/O-U only.
- **Corners/cards/player props for uncovered leagues** — StatsBomb open data lacks Bundesliga, Eredivisie, Primeira, Belgium, Turkey, Championship, 2nd divisions; API-Football free is season-limited (2022–24) → paid plan ($16–36/mo) required for current-season depth.

## Recommended sequencing

1. **This week:** Phase 0 markets (odd/even first — trivial + odds verified), fix `scrape-football-data.js` run to populate `match_stats` (unlocks HT + corners + cards + referee history in one shot).
2. **Next sprint:** 1H model + HT markets; corners model; odds snapshotter for extra markets within quota.
3. **Following:** cards model (needs referee aggregation), player props pilot on EPL/La Liga.
4. **Ongoing constraint:** The Odds API free tier (500/mo, ~213 left post-audit) cannot sustain per-fixture multi-market polling — either sample strategically or budget for a paid Odds API plan (~$30+/mo) before scaling past ~5 extra markets.
