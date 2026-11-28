# ODDLY — Football Betting-Market Inventory & Provider/Data Availability Audit

**Date:** 2026-12 (audit performed against live APIs + production DB)
**Scope:** Which betting markets ODDLY can realistically price **today** vs which are data-blocked.
**Companion docs:** `ODDLY-MARKET-DATA-REQUIREMENTS.md`, `ODDLY-MARKET-ROADMAP.md`

---

## 0. Executive summary

| Verdict | Markets |
|---|---|
| **BUILD NOW** (score-matrix derivable, zero new data) | 1X2, Double Chance, Draw No Bet, O/U all lines, BTTS, team totals, correct score, Asian handicap/spreads, goal margins, odd/even, clean sheet, win-to-nil, "to score 2+/3+" |
| **BUILD NOW (odds exist, model thin)** | Half-time markets (1H 1X2/O-U/BTTS/DC), HT/FT — The Odds API serves these; modeling needs an HT-λ split (trainable from StatsBomb events for ~22 comps or football-data.co.uk CSVs) |
| **BUILD WITH CHEAP DATA** | Corners, cards/bookings, shots — The Odds API serves them (event endpoint) **and** football-data.co.uk CSVs + StatsBomb events provide free history to model them |
| **PARTIAL / THIN** | Player props — The Odds API covers only EPL/Ligue 1/Bundesliga/Serie A/La Liga/MLS, US books only; StatsBomb gives us per-player shots/cards/goals history for ~22 comps |
| **BLOCKED / NOT RECOMMENDED** | In-play/live markets (no live data feed), outrights/futures (partial — The Odds API `outrights` works for soccer tournaments), to_qualify (sparse), period/inning markets (N/A for soccer) |

**Key structural finding:** `worker/models/market-goals.js` already builds a full Poisson **score grid** (`scoreGrid(homeLambda, awayLambda)`, 0–8 goals/team) and `worker/models/market-dixon-coles.js` builds a Dixon-Coles-adjusted grid (0–9). Everything derivable from a scoreline matrix — correct score, margins, odd/even, team totals, clean sheet, win-to-nil — can be priced **today with no new data source**, only new aggregation code over an existing grid.

**Key data finding:** we have **zero half-time scores in the DB** (`fixtures` has only `home_score`/`away_score`; `historical_matches` and `match_stats` tables exist but are **empty**). HT markets are priceable from odds but not yet *modelable* — unless we ingest HT history (see roadmap; football-data.co.uk CSVs provide it free back to 1993).

---

## 1. Provider audit (evidence)

### 1.1 The Odds API (`THE_ODDS_API_KEY`) — free tier, 500 req/month

**Live probes performed (2026-12):**

- `GET /v4/sports` → 47 active soccer keys. **All 23 leagues in our `fixtures` table map to a covered sport key** (see §1.1.3). Quota headers: `x-requests-used: 287`, `x-requests-remaining: 213` after this audit's probes (the probes themselves consumed ~110 credits — see cost warning below).
- `GET /v4/sports/{sport}/odds` accepts **only** `h2h`, `spreads`, `totals`, `outrights` (per docs; any other market → HTTP 422 `INVALID_MARKET` / "Markets not supported by this endpoint").
- `GET /v4/sports/{sport}/events/{eventId}/odds` accepts **all** soccer markets below, with `regions=eu,uk,us`.

**Verified working markets for soccer (soccer_epl probe, decimal odds):**

| Market key | Books seen | Notes |
|---|---|---|
| `h2h` | 42 (eu+uk) | 1X2 incl. Draw |
| `spreads` | 9 | **Asian handicap** (quarter lines e.g. ±0.25) |
| `totals` | 20 | O/U incl. quarter lines (2.75, 3.25…) |
| `h2h_3_way` | 43 | same as h2h |
| `btts` | 15 | Yes/No |
| `double_chance` | 12 | 1X / X2 / 12 |
| `team_totals` | 1 | sparse; Pinnacle-level coverage weak |
| `alternate_spreads` / `alternate_totals` / `alternate_team_totals` | 6 / 13 / 1 | full line ladders |
| `correct_score` | 5 | scorelines to 0-5+ |
| `correct_score_h1` | 4 | HT correct score |
| `odd_even` | 3–5 | Odd/Even total goals |
| `halftime_fulltime` | 6 | HT/FT 9-outcome market |
| `double_chance_h1` | 4 | 1H double chance |
| `btts_h1` / `btts_h2` | 4 / 1 | 1H/2H BTTS |
| `h2h_h1` / `h2h_h2` / `h2h_3_way_h1` | 5 / 2 / 6 | half-time 1X2 |
| `spreads_h1` | 3 | 1H Asian handicap |
| `totals_h1` | 4–7 | 1H O/U |
| `odd_even_h1` | 2 | 1H odd/even |
| `team_totals_h1` | 1 | 1H team totals — very sparse |
| `corners_1x2` | 6 | incl. **Pinnacle** |
| `alternate_totals_corners` | 12 | incl. **Pinnacle** |
| `alternate_spreads_corners` | 3 | incl. Pinnacle |
| `alternate_totals_cards` | 7 | incl. Pinnacle |
| `alternate_spreads_cards` | 2 | incl. Pinnacle |
| `alternate_team_totals_corners` | 7 | incl. Pinnacle |
| `player_shots` / `player_shots_alternate` / `player_shots_on_target` / `player_assists` / `player_fouls` | 1–6 | **only EPL, Ligue 1, Bundesliga, Serie A, La Liga, MLS; US books only** |
| `player_goal_scorer_anytime` / `player_first_goal_scorer` / `player_last_goal_scorer` / `player_to_receive_card` / `player_to_receive_red_card` | 2–11 | same coverage limits |
| `to_qualify` | 0 on EPL league match | only meaningful in cup ties |
| `draw_no_bet` | **422 invalid for soccer** | market exists in API but not offered for soccer (h2h already includes draw) |
| `ht_ft`, `first_half_*` aliases | invalid | correct key is `halftime_fulltime`, `*_h1` |

**⚠️ Quota economics (critical):**
- Cost = `markets × regions` per call. Bulk `/odds` is cheap: `h2h,spreads,totals` × `eu,uk` = 6 credits per sport key.
- **Every non-featured market requires one `/events/{id}/odds` call per fixture.** This audit burned ~110 credits probing 19 markets × 3 regions on a single event. At ~160 upcoming fixtures, one full extra-market sweep (e.g. `correct_score,btts,double_chance,odd_even,halftime_fulltime` × `eu,uk`) would cost ~160×5×2 = **1,600 credits — over 3× the entire monthly free quota.** Extra markets must be sampled (e.g. Pinnacle/best-price only, or top-N fixtures) or the plan upgraded.
- Historical odds (`/v4/historical/...`) require a paid plan.

**1.1.3 League coverage map (our `fixtures` → Odds API sport keys):**

| Our league | Odds API key | Covered? |
|---|---|---|
| Premier League | `soccer_epl` | ✅ |
| Championship | `soccer_efl_champ` | ✅ |
| League One / League Two | `soccer_england_league1/2` | ✅ |
| La Liga / LaLiga2 | `soccer_spain_la_liga` / `soccer_spain_segunda_division` | ✅ |
| Serie A / Serie B | `soccer_italy_serie_a/b` | ✅ |
| Ligue 1 / Ligue 2 | `soccer_france_ligue_one/two` | ✅ |
| Bundesliga / 2. Bundesliga | `soccer_germany_bundesliga/bundesliga2` | ✅ |
| Eredivisie | `soccer_netherlands_eredivisie` | ✅ |
| Primeira Liga | `soccer_portugal_primeira_liga` | ✅ |
| Belgian Pro League | `soccer_belgium_first_div` | ✅ |
| Super Lig | `soccer_turkey_super_league` | ✅ |
| Scottish Premiership | `soccer_spl` | ✅ |
| Champions League | `soccer_uefa_champs_league` | ✅ |
| MLS | `soccer_usa_mls` | ✅ |
| Brasileirão | `soccer_brazil_campeonato` | ✅ |

All leagues we price are covered. Odds API also covers ~30 more soccer comps we don't (Argentina, Australia, Austria, Denmark, Greece, Japan, Korea, Mexico, Norway, Poland, Russia, Saudi, Sweden, Switzerland, UCL/UEL/UECL, Nations League…).

### 1.2 API-Football (`API_FOOTBALL_KEY`) — free plan

- Auth requires `x-apisports-key` header (query `apikey=` → 403 "Missing application key").
- `GET /status` works; response headers show `x-ratelimit-requests-limit: 100`, `x-ratelimit-requests-remaining: 99`, `x-ratelimit-limit: 10` (per-minute).
- **However every data call returned** `{"requests":"You have reached the request limit for the day"}` despite the header showing 99 remaining — the daily counter appears already exhausted (likely by scheduled crons; `cron-*.json` files exist in repo root). Effectively **unusable until reset (00:00 UTC)** and fragile at 100 req/day.
- Per api-football.com docs + third-party docs: free plan = **all endpoints** (incl. `/odds` pre-match & in-play, `/fixtures/statistics`) but **only recent seasons (~2022–2024)**; current-season/live data requires paid ($16–36/mo for 7.5k–150k req/day).
- `/odds?fixture={id}&bookmaker={id}` returns per-bookmaker bet lists (Match Winner, Over/Under, BTTS, Double Chance, Draw No Bet, Asian Handicap, Half Time/Full Time, Corners, Cards — coverage varies by bookmaker). **Could not verify live** due to exhausted daily quota.
- `/fixtures/statistics?fixture={id}` returns per-team stat types: Shots on/off target, Fouls, Corners, Offsides, Ball Possession, Yellow/Red Cards, Saves, Passes, expected_goals (some bookmakers). **Season-limited on free plan.**

### 1.3 football-data.org API — key absent

- **No `FOOTBALL_DATA*` key in `.env.local`** (verified). Re-registration required for the API.
- Free tier: ~12 competitions, **1X2 odds only** — low value vs The Odds API.
- **However** the repo's real historical workhorse is **football-data.co.uk CSVs** (free, no key): `scripts/scrape-football-data.js` downloads per-league-season CSVs containing FT **and HT scores**, shots, SOT, fouls, **corners, yellow/red cards, referee**, and closing **B365 + Pinnacle 1X2 odds** — back to 1993 for ~20 leagues. It writes to `match_stats` (ht_home_goals, ht_away_goals, ht_result, home/away_corners, cards, shots…) and `odds_snapshots`.

### 1.4 StatsBomb open data — already partially ingested

- Source: `github.com/statsbomb/open-data` (CC BY 4.0). `data/statsbomb-open/competitions.json` = **80 competition-season entries, ~22 unique competitions** (EPL, La Liga, Ligue 1, Serie A, UCL, MLS, World Cup, Copa America, etc. — **not** Bundesliga, Eredivisie, Primeira, Belgium, Turkey, Championship).
- Ingested: `player_appearances` = **113,623 rows, 100% populated** for goals, assists, shots, SOT, xG, xA, key passes, tackles, interceptions, blocks, clearances, recoveries, aerial/ground duels, **yellow_cards, red_cards, minutes_played** (dates 1958→2025). `xg_features` = **87,356 rows** across **16 leagues** (2013→2026): xG for/against, shots, SOT, PPDA, possession.
- **Empty/missing:** `match_stats` (0 rows), `team_match_stats` (0), `live_stats` (0), `players` (0), `team_referee_stats` (0), `historical_matches` (0).
- **Verified by fetching a raw events file** (`data/events/3895292.json`, Bundesliga 2023/24): StatsBomb events include `period` (1/2), `type.name = "Pass"` with `pass.type.name = "Corner"` (**corners derivable**), `Shot` events with `shot.statsbomb.xg`, `Foul Committed`, and cards carry minute+type in lineup files → **HT scores, corners, cards, shots all derivable per match for the ~22 covered comps** — but this requires a new events-level ingest (only aggregates are stored today).

### 1.5 Our own DB (Supabase, 27,474 fixtures / 27,314 finished)

- `fixtures`: `home_score`, `away_score`, `status`, `referee_name`, `provider` — **no HT columns**. Providers: `backfill` 27,314 (history), `the-odds-api` 160 (scheduled, 2026-11-26→12-08).
- `predictions.market` distinct values + counts: `OU` 770, `DC` 231, `1X2` 229, `BTTS` 154, `DNB` 154, `HomeGoals` 154, `AwayGoals` 154.
- `odds_snapshots.market` values (2 bookmakers, snapshot window 2026-11-26→27 only — **history not retained**): `match_result` 1409, `over_under_2.5` 305, `double_chance` 153, `btts` 107, `draw_no_bet` 106, `over_under_2.75` 81, `over_under_3` 68, `over_under_3.25` 56, `over_under_3.5` 45, `over_under_3.75` 17, `over_under_2.25` 11, `over_under_4` 10, `over_under_2` 4, `over_under_4.25` 4.

---

## 2. Market taxonomy (categories A–L)

Legend — **Data**: what the model needs · **Odds src**: who serves the market · **Coverage**: have / partial / missing · **Model**: exists today? · **Verdict**.

### A. Match result (1X2)
- **Outcomes:** Home / Draw / Away. **Data:** team attack/defence ratings (have: 27k fixtures, xg_features, EWMA trackers). **Odds src:** Odds API `h2h`, football-data.co.uk, API-Football. **Coverage:** ✅ have. **Model:** ✅ market-1x2 + Dixon-Coles + meta-ensemble. **Verdict: LIVE TODAY.**

### B. Double chance / Draw-no-bet
- **Outcomes:** 1X, X2, 12 / Home, Away (stake refunded on draw). **Data:** same as A (derived from 1X2 probs). **Odds src:** Odds API `double_chance` (12 books); `draw_no_bet` NOT offered for soccer by Odds API — but derivable prices exist in our `odds_snapshots` (106 rows, likely football-data.co.uk DNB columns? actually NB: football-data.co.uk has no DNB; these rows need provenance check) — treat DNB odds as **sparse/verify**. **Coverage:** model ✅ (DC+DNB in meta-ensemble `allMarkets`), odds partial. **Verdict: LIVE TODAY** (DC); DNB model exists, odds coverage thin.

### C. Total goals O/U (all lines)
- **Outcomes:** Over/Under X.5 (and Asian quarter lines). **Data:** expected goals λ (have). **Odds src:** Odds API `totals`, `alternate_totals`; football-data.co.uk closing O/U? (CSV has B365 over/under 2.5 columns — yes `B365>2.5`/`<2.5` and Pinnacle `PS>2.5`/`<2.5`). **Coverage:** ✅ have (model lines 0.5–5.5 in market-dixon-coles; production emits 0.5–4.5). **Verdict: LIVE TODAY**; extend line coverage via score grid for any line.

### D. Both teams to score (BTTS)
- **Data:** joint score grid (have). **Odds src:** Odds API `btts` (15 books), API-Football. **Coverage:** ✅ have (market-btts + Platt calibration). **Verdict: LIVE TODAY.**

### E. Team totals (over/under team goals)
- **Data:** per-team goal distribution = grid marginals (have: `teamGoals` in market-dixon-coles, `HomeGoals_*`/`AwayGoals_*` in meta-ensemble). **Odds src:** Odds API `team_totals`/`alternate_team_totals` (**only 1 book in probe — Pinnacle absent**); football-data.co.uk has no team totals. **Coverage:** model ✅ partial, odds ❌ sparse. **Verdict: MODEL READY, ODDS-LIMITED** — build predictions; value-betting limited until odds source improves (API-Football `/odds` may carry team totals for some books — unverified).

### F. Correct score
- **Data:** full score grid (have — `scoreGrid`/`scoreGridDC` return raw grid). **Odds src:** Odds API `correct_score` (5 books) + `correct_score_h1`. **Coverage:** model derivable today (no dedicated model — grid IS the model, needs calibration check: raw Poisson over/underestimates longshot correlation; Dixon-Coles grid better). **Verdict: BUILDABLE NOW** — high complexity of price comparison (many outcomes, low liquidity) but technically trivial from existing grid.

### G. Goal handicap / margins ("win by exactly N", spread betting on margins)
- **Data:** grid margin distribution (have). **Odds src:** none directly (bookmakers offer Asian handicap on goals? No — soccer handicap is on match result = Asian handicap already covered; margin markets like "win by 2+" are niche). **Coverage:** model ✅ derivable. **Verdict: BUILDABLE NOW** as derivative markets (e.g. "home win by exactly 1", "2+ goal margin") — but odds rarely posted; mostly for exchange/bet-builder products.

### H. Odd/even total goals
- **Data:** total-goals distribution (have: `totalDist` in market-goals). **Odds src:** Odds API `odd_even` (3–5 books incl. Pinnacle). **Coverage:** ✅ model trivial, odds exist. **Verdict: BUILD NOW** — easiest new market; P(odd) directly from totalDist.

### I. Clean sheet / win-to-nil
- **Data:** grid row/col zeros (have). **Odds src:** **not offered** by Odds API for soccer (probed `clean_sheet`, `win_to_nil` → 422 invalid); API-Football bookmaker-dependent (some books post "Clean Sheet" bets — unverified). **Coverage:** model ✅ derivable (P(away scores 0) = column-0 marginal; WTN = grid cells). **Verdict: MODEL READY, ODDS MISSING** — can't price value without an odds feed; could surface as "team goals under 0.5" which IS available via team_totals (sparse).

### J. Half-time markets (1H 1X2, 1H O/U, 1H BTTS, 1H DC, 1H correct score, 1H odd/even, 1H team totals)
- **Data needed:** first-half goal λ split (typically λ_1H ≈ 44% of λ_FT; needs historical HT data to calibrate per league). **Have in DB: ❌ zero HT scores** (`match_stats`/`historical_matches` empty; `fixtures` no HT cols). **Obtainable free:** football-data.co.uk CSVs (HTHG/HTAG back to 1993, ~20 leagues) + StatsBomb events (`period=1`) for ~22 comps. **Odds src:** Odds API `h2h_h1`, `totals_h1`, `btts_h1`, `double_chance_h1`, `correct_score_h1`, `odd_even_h1`, `spreads_h1`, `team_totals_h1`, `h2h_3_way_h1` — **all verified live**, but coverage thin (1–7 books). **Model:** ❌ none yet (needs HT-λ model or half-split heuristic + calibration). **Verdict: NEXT** — real market demand, odds available, model is a modest extension of the score grid with a learned 1H/2H split.

### K. Half-time / Full-time (HT/FT 9-outcome)
- **Data:** joint P(HT result, FT result) — needs HT model (as J) + correlation between halves. **Odds src:** Odds API `halftime_fulltime` — **verified, 6 books** incl. betway/paddypower/skybet/betfair_ex_uk. **Model:** ❌. **Verdict: NEXT/LATER** — build after J; joint distribution needs more than independent halves (empirical HT→FT transition matrix from HT history).

### L. Corners
- **Data:** corner counts per team-match. **Have: ❌ none in DB** (`match_stats` empty). **Sources:** (a) football-data.co.uk CSVs — `HC`/`AC` free back to 1993 for ~20 leagues; (b) StatsBomb events `Pass/Corner` for ~22 comps (verified event type exists); (c) API-Football `/fixtures/statistics` (season-limited free); (d) Odds API serves odds but not stats. **Odds src:** Odds API `corners_1x2`, `alternate_totals_corners`, `alternate_spreads_corners`, `alternate_team_totals_corners` — **verified, incl. Pinnacle (12 books on totals)**. **Model:** ❌ needs corner-rate model (team corner-for/against EWMA + referee/venue effects — referee table exists but empty). **Verdict: NEXT** — data is free and plentiful via football-data.co.uk; model is a Poisson/count regression on corners analogous to goals.

### M. Cards / bookings
- **Data:** yellow/red card counts. **Have: partial** — `player_appearances.yellow_cards/red_cards` (113k rows, StatsBomb comps only; no team-match aggregation). **Sources:** football-data.co.uk `HY/AY/HR/AR` free; StatsBomb cards events; API-Football statistics. **Odds src:** Odds API `alternate_totals_cards`, `alternate_spreads_cards` — **verified (7/2 books incl. Pinnacle)**; player card props (`player_to_receive_card` 6 books) verified. **Model:** ❌ needs team card-rate model (referee is the dominant factor — `referee_name` exists on fixtures but `team_referee_stats`/`referee_stats` are empty; referee card tendencies must be built from football-data.co.uk `Referee` column). **Verdict: NEXT/LATER** — modelable but referee-history backfill is the long pole.

### N. Player props (shots, SOT, assists, goalscorer, cards)
- **Data:** per-player historical rates — **have ✅** (`player_appearances`: 113k rows with shots/SOT/goals/assists/xG/cards/minutes for ~22 comps; lineup-linked via `predicted-lineups.js`/`player_impact` infra). **Odds src:** Odds API player props — **verified but restricted: EPL, Ligue 1, Bundesliga, Serie A, La Liga, MLS only, US bookmakers only** (1–11 books; thin). API-Football `/odds` may add books — unverified. **Model:** ❌ none (would need per-player Poisson rates + lineup confirmation; `buildPredictedLineup` infra exists). **Verdict: LATER** — data exists for top-5 leagues; odds coverage too thin for value betting elsewhere; anytime-goalscorer props need goal-share modeling (doable: player goals/minutes × team λ).

### O. Specials / exotic
- **Highest scoring half, both halves over, win both halves, qualify (to_qualify), outrights/futures.**
- `outrights` works on Odds API for soccer tournaments (futures) — usable for competition-winner markets; model would need outright simulation (Monte Carlo over remaining fixtures — we have fixtures+Elo, feasible but low priority).
- `to_qualify`: 0 books on league match (knockout-only).
- Win-both-halves / highest-scoring-half: **no odds source** — skip.
- **Verdict: LATER/LOW.**

### P. In-play / live markets
- **Verdict: BLOCKED.** No live score/xG feed in stack (The Odds API has no in-play endpoint; API-Football in-play odds exist but require paid + a live-data pipeline we don't have; `live_stats` table empty). Out of scope.

---

## 3. What the score matrix already gives us (verification)

`worker/models/market-goals.js`:
- `scoreGrid(homeLambda, awayLambda, maxGoals=8)` → full P(home=i, away=j) grid (lines 23–31)
- `totalGoalsDist(grid)` → P(total=k) (lines 37–44)
- Exposes lambdas + grid on the result object consumed by `market-btts.js` and `meta-ensemble.js`.

`worker/models/market-dixon-coles.js`:
- `scoreGridDC(lambdaH, lambdaA, rho)` → Dixon-Coles τ-adjusted grid 0–9 (lines 79–98)
- `probsFromGrid` already computes: 1X2, O/U 0.5–5.5, BTTS, DC, DNB, team goals (lines 101–167)
- `toMarketsMap` emits the flat market-key format used by the harness (lines 174–194)

`worker/models/meta-ensemble.js` `allMarkets` (lines 250–281) already emits: 1X2, DC (3), OU (8 lines), BTTS, DNB, HomeGoals/AwayGoals Over 0.5/1.5.

**Derivable with ~20 lines of aggregation over the existing grid:** exact-score probs, margin distribution, odd/even, clean sheet, win-to-nil, "team to score 2+/3+", HT/FT *only if* an HT model is added (grid is FT-only).

---

## 4. Bottom line

- **Priceable & modelable today:** 1X2, DC, DNB, O/U, BTTS (already live) **plus** correct score, odd/even, team totals, clean sheet, win-to-nil, margin markets — all free from the existing Poisson/DC grid.
- **Odds-verified, model-missing:** all half-time markets + HT/FT (Odds API serves them; we lack HT training data → football-data.co.uk CSVs fix this free).
- **Data-blocked today, cheaply fixable:** corners & cards (free CSV/StatsBomb history + Odds API prices verified).
- **Genuinely thin:** player props (top-5 leagues only, US books), team totals (1 book), DNB odds for soccer.
- **Blocked:** in-play; anything needing paid historical odds (Odds API historical = paid; API-Football current-season = paid).
