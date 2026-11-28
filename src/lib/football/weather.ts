/**
 * ODDLY Match Weather Context
 *
 * Pure helpers for the fixture-weather feature (populated by
 * scripts/ingest-weather.ts from Open-Meteo — same approach as
 * worker/collect-weather.js, which uses the free no-key Open-Meteo API):
 *
 *   - wmoWeatherDescription(code)   — WMO weather-code → short label
 *   - goalWeatherIndex(...)          — 0..1 "goal-friendliness" score
 *
 * goalWeatherIndex semantics: 1.0 = neutral/ideal conditions, lower values
 * mean conditions that historically suppress goals (heavy rain, high wind,
 * extreme heat/cold, thunderstorms). It is a soft multiplier candidate —
 * NOT wired into any prediction weights.
 */

export interface WeatherInputs {
  temp_c?: number | null;
  precipitation_mm?: number | null;
  wind_kmh?: number | null;
  weather_code?: number | null;
}

/** WMO weather interpretation codes → human-readable condition label. */
export function wmoWeatherDescription(code: number | null | undefined): string {
  switch (code) {
    case 0: return "clear";
    case 1: return "mainly_clear";
    case 2: return "partly_cloudy";
    case 3: return "overcast";
    case 45: case 48: return "fog";
    case 51: return "light_drizzle";
    case 53: return "moderate_drizzle";
    case 55: return "dense_drizzle";
    case 56: case 57: return "freezing_drizzle";
    case 61: return "slight_rain";
    case 63: return "moderate_rain";
    case 65: return "heavy_rain";
    case 66: case 67: return "freezing_rain";
    case 71: return "slight_snow";
    case 73: return "moderate_snow";
    case 75: case 77: return "heavy_snow";
    case 80: return "slight_rain_showers";
    case 81: return "moderate_rain_showers";
    case 82: return "violent_rain_showers";
    case 85: return "slight_snow_showers";
    case 86: return "heavy_snow_showers";
    case 95: return "thunderstorm";
    case 96: case 99: return "thunderstorm_hail";
    default: return "unknown";
  }
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/**
 * Goal-weather index in [0,1].
 *
 *   index = 1 − penalties, where penalties accumulate from:
 *     - precipitation:      0 mm → 0, ≥10 mm → up to 0.15
 *     - wind:               ≤25 km/h → 0, ≥40 km/h → up to 0.15
 *     - temperature:        ideal band 8–24 °C; each °C outside costs
 *                           0.008, capped at 0.15
 *     - severe WMO codes:   heavy rain/violence/thunderstorm/snow → 0.10
 *
 * Returns null when no usable inputs are provided.
 */
export function goalWeatherIndex(w: WeatherInputs | null | undefined): number | null {
  if (!w) return null;
  const temp = typeof w.temp_c === "number" && Number.isFinite(w.temp_c) ? w.temp_c : null;
  const precip = typeof w.precipitation_mm === "number" && Number.isFinite(w.precipitation_mm)
    ? Math.max(0, w.precipitation_mm) : null;
  const wind = typeof w.wind_kmh === "number" && Number.isFinite(w.wind_kmh)
    ? Math.max(0, w.wind_kmh) : null;
  const code = typeof w.weather_code === "number" && Number.isFinite(w.weather_code)
    ? w.weather_code : null;

  if (temp == null && precip == null && wind == null && code == null) return null;

  let penalty = 0;

  // Precipitation: light rain is nearly neutral; heavy rain suppresses.
  if (precip != null) {
    penalty += Math.min(0.15, precip * 0.015); // 10 mm → 0.15
  }

  // Wind: calm to fresh is fine; gale-force suppresses.
  if (wind != null) {
    penalty += Math.min(0.15, Math.max(0, wind - 25) * 0.01); // 40 km/h → 0.15
  }

  // Temperature: ideal 8–24 °C, symmetric penalty outside the band.
  if (temp != null) {
    const dist = temp < 8 ? 8 - temp : temp > 24 ? temp - 24 : 0;
    penalty += Math.min(0.15, dist * 0.008);
  }

  // Severe WMO codes: heavy/violent precipitation, thunderstorms, snow.
  if (code != null) {
    const severe =
      code === 65 || code === 67 || code === 75 || code === 77 ||
      code === 82 || code === 86 ||
      (code >= 95 && code <= 99);
    if (severe) penalty += 0.1;
  }

  return Math.round(clamp01(1 - penalty) * 10000) / 10000;
}
