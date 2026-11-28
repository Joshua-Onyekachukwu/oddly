# ODDLY — Per-Market Data Requirements

**Date:** 2026-12 · Companion to `ODDLY-MARKET-INVENTORY.md`

For each market: exact tables/fields needed, current status, cheapest gap-filler.

---

## A. Match result (1X2) — ✅ READY

| Need | Table / field | Status |
|---|---|---|
| FT scores | `fixtures.home_score`, `away_score` | ✅ 27,314 finished |
| Team ratings | EWMA trackers (`ensemble-model.js`), `xg_features` (87k rows, 16 leagues, xG/shots/PPDA/possession) | ✅ |
| Referee | `fixtures.referee_name` | ⚠️ populated? verify coverage |
| Odds | `odds_snapshots.market='match_result'` | ⚠️ only ~2 days retained; live fetch via Odds API `h2h` / football-data.co.uk closing odds |

## B. Double chance / DNB — ✅ READY (model) / ⚠️ odds thin

| Need | Status |
|---|---|
| DC probs | ✅ `meta-ensemble` `allMarkets` DC_1X/X2/12 |
| DNB probs | ✅ `DNB_Home/Away` derived from 1X2 |
| DC odds | ✅ Odds API `double_chance` (12 books); `odds_snapshots.market='double_chance'` |
| DNB odds | ⚠️ Odds API rejects `draw_no_bet` for soccer; `odds_snapshots.market='draw_no_bet'` has 106 rows — **provenance unverified**; football-data.co.uk has no DNB column. Gap: none cheap; DNB price ≈ reconstructible from h2h (H/(H+D) fair odds) — model already does this. |

## C. O/U totals — ✅ READY

| Need | Status |
|---|---|
| Total-goals dist | ✅ `market-goals.scoreGrid` → `totalGoalsDist`; DC grid equivalent |
| Lines | ✅ model emits 0.5–5.5 (DC) / 0.5–4.5 (prod); grid supports **any** line incl. Asian .25/.75 by interpolation |
| Odds | ✅ Odds API `totals` (20 books, quarter lines) + `alternate_totals`; football-data.co.uk `B365>2.5`/`PS>2.5` etc. |

## D. BTTS — ✅ READY

| Need | Status |
|---|---|
| P(both score) | ✅ `market-btts.js` + Platt calibration (`data/calibration/1x2-recal.json`) |
| Odds | ✅ Odds API `btts` (15 books); `odds_snapshots.market='btts'` |

## E. Team totals — ⚠️ MODEL READY / ODDS SPARSE

| Need | Status |
|---|---|
| Team goal dist | ✅ grid marginals (`market-dixon-coles.teamGoals`, `HomeGoals_*`/`AwayGoals_*`) |
| Odds | ❌ Odds API `team_totals` returned **1 bookmaker** in probe; `alternate_team_totals` 1 book. football-data.co.uk: none. API-Football `/odds`: bookmaker-dependent, unverified. **Cheapest fix:** accept thin coverage for now, or upgrade Odds API plan doesn't help (coverage is bookmaker-driven, not plan-driven); API-Football paid ($16/mo) likely adds bet365 team totals — **unverified, test when quota resets**. |

## F. Correct score — ✅ MODEL DERIVABLE TODAY

| Need | Status |
|---|---|
| P(score=i,j) | ✅ `scoreGrid` / `scoreGridDC` — raw grid already returned by `predict()` (`resultGoals.grid`, `DixonColesTracker.predict().grid`) |
| Calibration | ⚠️ raw independent-Poisson grid will misprice longshots; DC grid better; ideally fit Dixon-Coles ρ + maybe bivariate tail inflation on 27k finished fixtures (all data present) |
| Odds | ✅ Odds API `correct_score` (5 books) + `correct_score_h1` via `/events/{id}/odds` — **expensive: per-fixture call × markets × regions** |

## G. Margins / "win by N" — ✅ DERIVABLE, ODDS RARE

| Need | Status |
|---|---|
| Margin dist | ✅ Σ grid over i−j=k |
| Odds | ❌ no direct market; nearest is Asian `spreads` (handicap on result, already covered) and `alternate_spreads`. "Win by exactly 2" type bets only exist on exchanges — **low priority**. |

## H. Odd/even total goals — ✅ READY

| Need | Status |
|---|---|
| P(total odd) | ✅ `totalDist` parity sum |
| Odds | ✅ Odds API `odd_even` (3–5 books incl. Pinnacle), `odd_even_h1` |

## I. Clean sheet / win-to-nil — ⚠️ MODEL READY / NO ODDS FEED

| Need | Status |
|---|---|
| P(team concedes 0) | ✅ grid column/row marginal at 0 |
| Win-to-nil | ✅ cells i>0,j=0 (home WTN) etc. |
| Odds | ❌ Odds API has no `clean_sheet`/`win_to_nil` key for soccer (422 verified). Closest priced equivalents: `team_totals` Under 0.5 (sparse, 1 book) and correct-score "X:0" lines. API-Football bookmakers may carry "Clean Sheet" — **unverified**. |

## J. Half-time markets (1H 1X2 / O-U / BTTS / DC / CS / odd-even / team totals / spreads) — ⚠️ ODDS YES, MODEL+DATA NO

| Need | Table / field | Status |
|---|---|---|
| HT scores (train/calibrate) | `match_stats.ht_home_goals/ht_away_goals/ht_result` — **table exists, 0 rows**; `historical_matches.halftime_home/away` — **0 rows**; `fixtures` has NO HT columns | ❌ EMPTY |
| HT odds | Odds API `h2h_h1`, `h2h_3_way_h1`, `totals_h1`, `btts_h1`, `btts_h2`, `double_chance_h1`, `correct_score_h1`, `odd_even_h1`, `spreads_h1`, `team_totals_h1` — all verified live (1–7 books each) | ✅ |
| 1H/2H goal split | Not modeled anywhere — need λ_1H ≈ f(λ_FT, league). Football historically ~44% of goals in 1H | ❌ |

**Cheapest gap-fillers (ranked):**
1. **football-data.co.uk CSVs** — `HTHG`/`HTAG`/`HTR` columns, free, no key, ~20 leagues back to 1993/1998. `scripts/scrape-football-data.js` already parses them into `match_stats` — it simply has never produced rows (table empty). **Re-run + fix = instant HT history for all top leagues.**
2. **StatsBomb events** (`period=1` shots/goals) for ~22 comps — needs new events ingest; free.
3. API-Football `/fixtures?ids=` returns `score.halftime` — free tier season-limited (2022–24), 100 req/day.

## K. HT/FT — ⚠️ needs J first

| Need | Status |
|---|---|
| Joint P(HTres, FTres) | ❌ needs HT model + empirical HT→FT transition matrix (9×9) — trainable once HT history lands |
| Odds | ✅ `halftime_fulltime` verified (6 books: betway, betrivers, fanduel, paddypower, skybet, betfair_ex_uk) |

## L. Corners — ⚠️ DATA FREE, MODEL MISSING

| Need | Table / field | Status |
|---|---|---|
| Corner counts | `match_stats.home_corners`/`away_corners` — **columns confirmed present** (also `home/away_yellow_cards`, `home/away_red_cards`, `ht_home_goals`, `ht_away_goals`, `ht_result`, `home/away_shots`, `home/away_shots_on_target`, `home/away_fouls`, `referee_name`) — table has **0 rows** | ❌ schema ready, no data |
| Free history | football-data.co.uk `HC`/`AC` (1993+, ~20 leagues); StatsBomb `Pass/Corner` events (~22 comps, verified type exists in events JSON) | ✅ obtainable |
| Odds | ✅ `corners_1x2` (6 books), `alternate_totals_corners` (**12 books incl. Pinnacle**), `alternate_spreads_corners` (3), `alternate_team_totals_corners` (7) |
| Model | ❌ needs corner-for/against EWMA + referee/venue adjustment; referee data empty (`team_referee_stats` 0 rows) |

## M. Cards / bookings — ⚠️ PARTIAL PLAYER DATA, NO TEAM AGGREGATES

| Need | Status |
|---|---|
| Card counts per match | `player_appearances.yellow_cards/red_cards` ✅ 113k rows but **StatsBomb comps only** (~22, missing Bundesliga/Eredivisie/Primeira/Belgium/Turkey/Championship) and per-player not per-match-team; needs SUM aggregation by fixture+team |
| Referee card tendencies | ❌ `fixtures.referee_name` exists; `referee_stats`/`team_referee_stats` tables exist but **0 rows**. football-data.co.uk `Referee`+`HY/AY/HR/AR` can build this free |
| Odds | ✅ `alternate_totals_cards` (7 books incl. Pinnacle), `alternate_spreads_cards` (2), `player_to_receive_card` (6), `player_to_receive_red_card` (2) |

## N. Player props — ⚠️ DATA PARTIAL, ODDS THIN

| Need | Status |
|---|---|
| Player rates | ✅ `player_appearances` (goals, assists, shots, SOT, xG, minutes, lineup flags) — 113k rows; `players` table empty but appearances carry denormalized `player_name(_normalized)` + `external_player_id` |
| Predicted lineups | ✅ `worker/predicted-lineups.js`, `player_impact*` tables exist |
| Odds coverage | ❌ Odds API player props: **EPL, Ligue 1, Bundesliga, Serie A, La Liga, MLS only; US books only** (verified). Our other ~17 leagues: no prop odds |
| Missing comps in player data | Bundesliga, Eredivisie, Primeira, Belgium, Turkey, Championship, LaLiga2, Ligue 2, Serie B — StatsBomb open data doesn't cover them; API-Football lineups/stats season-limited |

## O. Specials (outrights, to_qualify, exotic) — ⚠️ LOW VALUE

| Market | Status |
|---|---|
| `outrights` (competition winner) | ✅ Odds API supports for soccer tournaments; model would need tournament Monte-Carlo — feasible, low priority |
| `to_qualify` | ⚠️ verified 0 books on league fixture; cup-only |
| Win both halves / highest scoring half / BTTS both halves | ❌ no odds source found (not in Odds API market list) |

## P. In-play — ❌ BLOCKED

No live feed: Odds API has no in-play endpoint; API-Football in-play odds exist but need paid plan + live-score pipeline; `live_stats` table empty.

---

## Gap-fill cost summary (cheapest → expensive)

| Gap | Cheapest source | Cost | Coverage |
|---|---|---|---|
| HT scores + corners + cards + shots + closing odds | **football-data.co.uk CSVs** via existing `scripts/scrape-football-data.js` (fix + run) | Free, no key | ~20 leagues, 1993→present |
| HT scores / corners / cards (alt) | StatsBomb events ingest (new script) | Free (CC BY) | ~22 comps incl. UCL/MLS; misses Bundesliga etc. |
| Current-season HT/corners/cards | API-Football `/fixtures/statistics`, `/odds` | Free 100 req/day (fragile), seasons ~2022–24; paid $16+/mo for current | All covered leagues |
| Extra market odds (CS, HT/FT, corners…) | Odds API `/events/{id}/odds` | **Quota-expensive** — ~1 credit/market/region/fixture; 160 fixtures × 5 markets × 2 regions ≈ 1,600 credits > monthly free quota → sample fixtures or upgrade plan |
| Player props odds beyond top-5 leagues | API-Football `/odds` bookmakers (bet365 etc.) | Paid plan likely required for depth | All leagues, book-dependent |
| Historical odds (closing lines) | Odds API `/v4/historical` | **Paid only** | — |
| football-data.org API | Re-register (key absent) | Free tier = ~12 comps, 1X2 only | Low value vs CSVs |
