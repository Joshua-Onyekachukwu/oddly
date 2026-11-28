/** "2026-11-29T19:00:00+00:00" → { day: "SAT 29 NOV", time: "19:00" } (UTC) */
export function formatKickoff(iso: string): { day: string; time: string } {
  if (!iso) return { day: "TBD", time: "--:--" };
  try {
    const d = new Date(iso);
    const day = d.toLocaleDateString("en-GB", {
      weekday: "short",
      day: "2-digit",
      month: "short",
      timeZone: "UTC",
    });
    const time = d.toLocaleTimeString("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: "UTC",
    });
    return { day: day.toUpperCase(), time };
  } catch {
    return { day: "TBD", time: "--:--" };
  }
}

const MARKET_LABELS: Record<string, string> = {
  "1X2": "Match Result",
  OU: "Goals O/U",
  BTTS: "Both Teams Score",
  DC: "Double Chance",
  DNB: "Draw No Bet",
  HomeGoals: "Home Goals",
  AwayGoals: "Away Goals",
};

const SELECTION_LABELS: Record<string, string> = {
  home: "Home",
  draw: "Draw",
  away: "Away",
  yes: "Yes",
  no: "No",
  "1x": "1 or X",
  "x2": "X or 2",
  "12": "1 or 2",
};

/** "OU" + "over_3.5" → "Goals O/U · Over 3.5" */
export function marketLabel(market: string, selection: string): string {
  const m = MARKET_LABELS[market] || market.replace(/_/g, " ");
  let s = selection.replace(/_/g, " ");
  const base = SELECTION_LABELS[selection.toLowerCase()];
  if (base) s = base;
  // over_3.5 → "Over 3.5"
  s = s.replace(/^over /i, "Over ").replace(/^under /i, "Under ");
  return `${m} · ${s}`;
}

export function pct(fraction: number, digits = 1): string {
  return `${(fraction * 100).toFixed(digits)}%`;
}
