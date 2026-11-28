/**
 * ODDLY Travel / Venue Geometry
 *
 * Pure helpers for the "travel distance" match-context feature:
 *   - travelDistanceKm(homeVenue, awayVenue)  — haversine great-circle km
 *   - travelFatigueFactor(km)                 — 0..1 fatigue score
 *
 * Also exports the curated geo tables used by the venue/weather/manager
 * ingesters:
 *   - CITY_COORDS       — city name (lowercase) → {lat,lng}; ported from
 *                         worker/collect-weather.js CITY_DB plus extra cities
 *   - COUNTRY_CENTROIDS — country name (lowercase) → capital/hub centroid
 *
 * Accuracy notes:
 *   - API-Football venue.city values are free-text ("Manchester", "Lyon");
 *     CITY_COORDS covers the major football cities. Cities not in the table
 *     fall back to the venue's country centroid (accuracy ~50–300 km).
 *   - Country centroids are capital/hub approximations, NOT true centroids —
 *     good enough for weather lookups and coarse travel estimates.
 */

export interface LatLng {
  lat: number;
  lng: number;
}

/** Venue-ish row: explicit coords win, then city, then country. */
export interface VenueLike {
  venue_lat?: number | null;
  venue_lng?: number | null;
  venue_city?: string | null;
  venue_country?: string | null;
}

// ─── Haversine ────────────────────────────────────────────────────────────

const EARTH_RADIUS_KM = 6371.0088;

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * Great-circle distance in km between two {lat,lng} points.
 * Returns null when either point is missing/invalid.
 */
export function travelDistanceKm(
  home: LatLng | null | undefined,
  away: LatLng | null | undefined
): number | null {
  if (!home || !away) return null;
  const { lat: lat1, lng: lon1 } = home;
  const { lat: lat2, lng: lon2 } = away;
  if (
    !Number.isFinite(lat1) || !Number.isFinite(lon1) ||
    !Number.isFinite(lat2) || !Number.isFinite(lon2) ||
    Math.abs(lat1) > 90 || Math.abs(lat2) > 90 ||
    Math.abs(lon1) > 180 || Math.abs(lon2) > 180
  ) {
    return null;
  }
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Travel fatigue score in [0,1]: 0 = no travel, 1 = extreme haul.
 * Linear ramp saturating at TRAVEL_FULL_KM (2500 km ≈ intercontinental).
 * A ~500 km domestic trip scores ~0.2; London→Moscow (~2500 km) scores 1.0.
 */
export const TRAVEL_FULL_KM = 2500;

export function travelFatigueFactor(km: number | null | undefined): number {
  if (km == null || !Number.isFinite(km) || km <= 0) return 0;
  return Math.min(1, km / TRAVEL_FULL_KM);
}

// ─── Geo lookup tables ────────────────────────────────────────────────────

function normKey(s: string | null | undefined): string {
  return (s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

/** Exact city lookup, accent/case-insensitive. */
export function coordsForCity(city: string | null | undefined): LatLng | null {
  const k = normKey(city);
  if (!k) return null;
  const hit = CITY_COORDS[k];
  return hit ? { lat: hit.lat, lng: hit.lng } : null;
}

/** Country centroid lookup (lowercase country name). */
export function coordsForCountry(country: string | null | undefined): LatLng | null {
  const k = normKey(country);
  if (!k) return null;
  const hit = COUNTRY_CENTROIDS[k];
  return hit ? { lat: hit.lat, lng: hit.lng } : null;
}

/**
 * Resolve coordinates for a venue-ish object:
 *   1. explicit venue_lat/venue_lng (API-Football /venues when available)
 *   2. CITY_COORDS[venue_city]
 *   3. COUNTRY_CENTROIDS[venue_country]
 *   4. null
 */
export function resolveVenueCoords(v: VenueLike | null | undefined): LatLng | null {
  if (!v) return null;
  if (
    typeof v.venue_lat === "number" && typeof v.venue_lng === "number" &&
    Number.isFinite(v.venue_lat) && Number.isFinite(v.venue_lng)
  ) {
    return { lat: v.venue_lat, lng: v.venue_lng };
  }
  return coordsForCity(v.venue_city) || coordsForCountry(v.venue_country);
}

// ─── Curated geo tables ───────────────────────────────────────────────────

// City coordinates (lat,lng) — ported from worker/collect-weather.js CITY_DB,
// plus extra European/MLS cities needed for venue.city values seen in
// API-Football /teams?league&season responses.
export const CITY_COORDS: Record<string, LatLng> = {
  "ajaccio": { lat: 41.9192, lng: 8.7386 },
  "al ain": { lat: 24.2075, lng: 55.8061 },
  "amsterdam": { lat: 52.3143, lng: 4.9419 },
  "antwerp": { lat: 51.2194, lng: 4.4025 },
  "atlanta": { lat: 33.7554, lng: -84.401 },
  "augsburg": { lat: 48.3314, lng: 10.8914 },
  "austin": { lat: 30.2672, lng: -97.7431 },
  "avellaneda": { lat: -34.668, lng: -58.531 },
  "barcelona": { lat: 41.3809, lng: 2.1228 },
  "belo horizonte": { lat: -19.8969, lng: -43.9694 },
  "bergamo": { lat: 45.7081, lng: 9.6819 },
  "berlin": { lat: 52.5486, lng: 13.5725 },
  "bilbao": { lat: 43.2641, lng: -2.9494 },
  "birmingham": { lat: 52.5092, lng: -1.8847 },
  "blackburn": { lat: 53.724, lng: -2.4926 },
  "bochum": { lat: 51.4925, lng: 7.2361 },
  "bologna": { lat: 44.4949, lng: 11.3426 },
  "bolton": { lat: 53.5784, lng: -2.5336 },
  "bordeaux": { lat: 44.8281, lng: -0.5792 },
  "bournemouth": { lat: 50.7352, lng: -1.8384 },
  "braga": { lat: 41.5518, lng: -8.4229 },
  "bremen": { lat: 53.08, lng: 8.8 },
  "brest": { lat: 48.3904, lng: -4.4861 },
  "brighton": { lat: 50.8616, lng: -0.0837 },
  "bristol": { lat: 51.4545, lng: -2.5879 },
  "brussels": { lat: 50.8503, lng: 4.3517 },
  "bruges": { lat: 51.2093, lng: 3.2247 },
  "buenos aires": { lat: -34.6356, lng: -58.3649 },
  "burnley": { lat: 53.789, lng: -2.2303 },
  "cagliari": { lat: 39.2238, lng: 9.1217 },
  "cairo": { lat: 30.0444, lng: 31.2357 },
  "cardiff": { lat: 51.4816, lng: -3.1791 },
  "chapeco": { lat: -27.1, lng: -52.6167 },
  "charleroi": { lat: 50.4108, lng: 4.4446 },
  "chicago": { lat: 41.8781, lng: -87.6298 },
  "cincinnati": { lat: 39.1031, lng: -84.512 },
  "cologne": { lat: 50.9333, lng: 6.875 },
  "columbus": { lat: 39.9612, lng: -82.9988 },
  "como": { lat: 45.8081, lng: 9.0853 },
  "cordoba": { lat: -31.4135, lng: -64.1818 },
  "coventry": { lat: 52.4055, lng: -1.5198 },
  "cuiaba": { lat: -15.6014, lng: -56.0979 },
  "curitiba": { lat: -25.4184, lng: -49.2567 },
  "dallas": { lat: 32.7767, lng: -96.797 },
  "den haag": { lat: 52.07, lng: 4.3 },
  "dortmund": { lat: 51.4926, lng: 7.4519 },
  "dubai": { lat: 25.235, lng: 55.271 },
  "dublin": { lat: 53.3498, lng: -6.2603 },
  "dundee": { lat: 56.462, lng: -2.9707 },
  "eindhoven": { lat: 51.4403, lng: 5.466 },
  "empoli": { lat: 43.7176, lng: 10.8481 },
  "edinburgh": { lat: 55.9533, lng: -3.1883 },
  "florence": { lat: 43.7806, lng: 11.2823 },
  "florencio varela": { lat: -34.7, lng: -58.28 },
  "fort lauderdale": { lat: 25.958, lng: -80.2389 },
  "fortaleza": { lat: -3.7319, lng: -38.5267 },
  "frankfurt": { lat: 50.0685, lng: 8.6454 },
  "freiburg": { lat: 48.0225, lng: 7.8375 },
  "genk": { lat: 50.965, lng: 5.5 },
  "genoa": { lat: 44.4128, lng: 8.931 },
  "ghent": { lat: 51.0543, lng: 3.7174 },
  "glasgow": { lat: 55.8642, lng: -4.2518 },
  "getafe": { lat: 40.3, lng: -3.7333 },
  "goiania": { lat: -16.6869, lng: -49.2648 },
  "guadalajara": { lat: 20.6812, lng: -103.3515 },
  "guangzhou": { lat: 23.1291, lng: 113.2644 },
  "guimaraes": { lat: 41.4475, lng: -8.2863 },
  "hamburg": { lat: 53.5614, lng: 10.0264 },
  "houston": { lat: 29.7604, lng: -95.3698 },
  "hull": { lat: 53.7465, lng: -0.3671 },
  "ipswich": { lat: 52.0537, lng: 1.1383 },
  "istanbul": { lat: 41.0422, lng: 28.9864 },
  "johannesburg": { lat: -26.1929, lng: 28.0646 },
  "kawasaki": { lat: 35.5308, lng: 139.7031 },
  "kiel": { lat: 54.3233, lng: 10.1414 },
  "kilmarnock": { lat: 55.611, lng: -4.5128 },
  "la coruna": { lat: 43.3714, lng: -8.396 },
  "la plata": { lat: -34.8056, lng: -57.9545 },
  "lanus": { lat: -34.6986, lng: -58.3953 },
  "las palmas": { lat: 28.1007, lng: -15.4314 },
  "lecce": { lat: 40.3515, lng: 18.175 },
  "leeds": { lat: 53.7774, lng: -1.5722 },
  "leganes": { lat: 40.3298, lng: -3.7596 },
  "leipzig": { lat: 51.3461, lng: 12.3461 },
  "lens": { lat: 50.4272, lng: 2.8328 },
  "leverkusen": { lat: 51.0384, lng: 7.0023 },
  "liege": { lat: 50.6326, lng: 5.5797 },
  "lille": { lat: 50.6292, lng: 3.0573 },
  "lisbon": { lat: 38.661, lng: -9.1631 },
  "livingston": { lat: 55.8831, lng: -3.5163 },
  "liverpool": { lat: 53.4308, lng: -2.9608 },
  "london": { lat: 51.5549, lng: -0.1084 },
  "los angeles": { lat: 34.0127, lng: -118.2841 },
  "lyon": { lat: 45.7654, lng: 4.9822 },
  "madrid": { lat: 40.4531, lng: -3.6883 },
  "mainz": { lat: 49.9928, lng: 8.2478 },
  "manchester": { lat: 53.4831, lng: -2.2004 },
  "marseille": { lat: 43.2698, lng: 5.3959 },
  "melbourne": { lat: -37.8136, lng: 144.9631 },
  "mendoza": { lat: -33, lng: -68.3333 },
  "mexico city": { lat: 19.3029, lng: -99.1505 },
  "mechelen": { lat: 51.025, lng: 4.4776 },
  "middlesbrough": { lat: 54.5782, lng: -1.217 },
  "milan": { lat: 45.4781, lng: 9.124 },
  "monaco": { lat: 43.705, lng: 7.3906 },
  "monchengladbach": { lat: 51.1714, lng: 6.7245 },
  "monterrey": { lat: 25.6714, lng: -100.3085 },
  "montpellier": { lat: 43.6108, lng: 3.8376 },
  "monza": { lat: 45.5845, lng: 9.2744 },
  "motherwell": { lat: 55.795, lng: -3.6337 },
  "munich": { lat: 48.2188, lng: 11.6247 },
  "nantes": { lat: 47.2558, lng: -1.5244 },
  "naples": { lat: 40.828, lng: 14.1929 },
  "nashville": { lat: 36.1627, lng: -86.7816 },
  "newcastle": { lat: 54.9756, lng: -1.6217 },
  "nice": { lat: 43.705, lng: 7.2664 },
  "norwich": { lat: 52.6204, lng: 1.3067 },
  "nottingham": { lat: 52.9399, lng: -1.1323 },
  "oviedo": { lat: 42.9786, lng: -5.87 },
  "palma": { lat: 39.5714, lng: 2.6502 },
  "pamplona": { lat: 42.7948, lng: -1.6328 },
  "paris": { lat: 48.9244, lng: 2.3601 },
  "parma": { lat: 44.8015, lng: 10.3279 },
  "perth": { lat: 56.3958, lng: -3.4649 },
  "philadelphia": { lat: 39.9526, lng: -75.1652 },
  "phoenix": { lat: 33.4484, lng: -112.074 },
  "portland": { lat: 45.5152, lng: -122.6784 },
  "porto alegre": { lat: -30.0325, lng: -51.2306 },
  "porto": { lat: 41.1614, lng: -8.6314 },
  "pretoria": { lat: -25.7099, lng: 28.1847 },
  "recife": { lat: -8.0476, lng: -34.877 },
  "reims": { lat: 49.2517, lng: 3.8286 },
  "rennes": { lat: 48.1034, lng: -1.6723 },
  "rio de janeiro": { lat: -22.9121, lng: -43.1762 },
  "riyadh": { lat: 24.7136, lng: 46.6753 },
  "rize": { lat: 41.0201, lng: 40.5234 },
  "rome": { lat: 41.9341, lng: 12.4547 },
  "rosario": { lat: -32.9468, lng: -60.6505 },
  "rotterdam": { lat: 51.8939, lng: 4.5205 },
  "saint-etienne": { lat: 45.44, lng: 4.39 },
  "saitama": { lat: 35.8617, lng: 139.6455 },
  "salvador": { lat: -12.9714, lng: -38.5124 },
  "san jose": { lat: 37.3382, lng: -121.8863 },
  "san sebastian": { lat: 43.3012, lng: -1.9736 },
  "santa fe": { lat: -31.25, lng: -61.5 },
  "santos": { lat: -23.9608, lng: -46.3336 },
  "sao paulo": { lat: -23.526, lng: -46.6758 },
  "sassuolo": { lat: 44.7281, lng: 10.7281 },
  "seattle": { lat: 47.5952, lng: -122.3316 },
  "sevilla": { lat: 37.384, lng: -5.9708 },
  "shanghai": { lat: 31.2304, lng: 121.4737 },
  "sheffield": { lat: 53.3703, lng: -1.4712 },
  "sinsheim": { lat: 49.2875, lng: 8.8875 },
  "southampton": { lat: 50.9058, lng: -1.391 },
  "st. louis": { lat: 38.627, lng: -90.1994 },
  "stoke": { lat: 53.0027, lng: -2.1794 },
  "strasbourg": { lat: 48.5569, lng: 7.7689 },
  "stuttgart": { lat: 48.7823, lng: 9.2346 },
  "sunderland": { lat: 54.9144, lng: -1.388 },
  "swindon": { lat: 51.5558, lng: -1.7797 },
  "sydney": { lat: -33.8688, lng: 151.2093 },
  "toulouse": { lat: 43.6047, lng: 1.4442 },
  "trabzon": { lat: 40.9839, lng: 39.7178 },
  "turin": { lat: 45.1096, lng: 7.6413 },
  "udine": { lat: 46.0694, lng: 13.2364 },
  "valencia": { lat: 39.4747, lng: -0.3583 },
  "valladolid": { lat: 41.6334, lng: -4.7579 },
  "vancouver": { lat: 49.2827, lng: -123.1207 },
  "venice": { lat: 45.4408, lng: 12.3155 },
  "verona": { lat: 45.4384, lng: 10.9916 },
  "vigo": { lat: 42.2161, lng: -8.7424 },
  "villarreal": { lat: 39.9459, lng: -0.1989 },
  "vitoria": { lat: 42.836, lng: -2.6743 },
  "wolfsburg": { lat: 52.4227, lng: 10.7865 },
  "wolverhampton": { lat: 52.5903, lng: -2.1306 },
  "yokohama": { lat: 35.4437, lng: 139.638 },
};

// Country-level fallback centroids (capital / football hub). Lowercase keys.
export const COUNTRY_CENTROIDS: Record<string, LatLng> = {
  "algeria": { lat: 36.7538, lng: 3.0588 },
  "argentina": { lat: -34.6037, lng: -58.3816 },
  "australia": { lat: -33.8688, lng: 151.2093 },
  "austria": { lat: 48.2082, lng: 16.3738 },
  "belgium": { lat: 50.8503, lng: 4.3517 },
  "bolivia": { lat: -16.5, lng: -68.15 },
  "brazil": { lat: -22.9068, lng: -43.1729 },
  "cameroon": { lat: 3.848, lng: 11.5021 },
  "canada": { lat: 45.4215, lng: -75.6972 },
  "chile": { lat: -33.4489, lng: -70.6693 },
  "china": { lat: 39.9042, lng: 116.4074 },
  "colombia": { lat: 4.711, lng: -74.0721 },
  "croatia": { lat: 45.815, lng: 15.9819 },
  "cyprus": { lat: 35.1856, lng: 33.3823 },
  "czech republic": { lat: 50.0755, lng: 14.4378 },
  "denmark": { lat: 55.6761, lng: 12.5683 },
  "ecuador": { lat: -0.1807, lng: -78.4678 },
  "egypt": { lat: 30.0444, lng: 31.2357 },
  "england": { lat: 52.4862, lng: -1.8904 },
  "france": { lat: 48.8566, lng: 2.3522 },
  "germany": { lat: 52.52, lng: 13.405 },
  "ghana": { lat: 5.6037, lng: -0.187 },
  "greece": { lat: 37.9838, lng: 23.7275 },
  "hungary": { lat: 47.4979, lng: 19.0402 },
  "india": { lat: 28.6139, lng: 77.209 },
  "indonesia": { lat: -6.2088, lng: 106.8456 },
  "ireland": { lat: 53.3498, lng: -6.2603 },
  "israel": { lat: 31.7683, lng: 35.2137 },
  "italy": { lat: 45.4642, lng: 9.19 },
  "japan": { lat: 35.6762, lng: 139.6503 },
  "mexico": { lat: 19.4326, lng: -99.1332 },
  "morocco": { lat: 33.9716, lng: -6.8498 },
  "netherlands": { lat: 52.3676, lng: 4.9041 },
  "new zealand": { lat: -36.8485, lng: 174.7633 },
  "nigeria": { lat: 9.0765, lng: 7.3986 },
  "norway": { lat: 59.9139, lng: 10.7522 },
  "paraguay": { lat: -25.2637, lng: -57.5759 },
  "peru": { lat: -12.0464, lng: -77.0428 },
  "poland": { lat: 52.2297, lng: 21.0122 },
  "portugal": { lat: 38.7223, lng: -9.1393 },
  "romania": { lat: 44.4268, lng: 26.1025 },
  "saudi arabia": { lat: 24.7136, lng: 46.6753 },
  "scotland": { lat: 55.8642, lng: -4.2518 },
  "senegal": { lat: 14.7167, lng: -17.4677 },
  "serbia": { lat: 44.7866, lng: 20.4489 },
  "south africa": { lat: -26.2041, lng: 28.0473 },
  "south korea": { lat: 37.5665, lng: 126.978 },
  "spain": { lat: 40.4168, lng: -3.7038 },
  "sweden": { lat: 59.3293, lng: 18.0686 },
  "switzerland": { lat: 47.3769, lng: 8.5417 },
  "thailand": { lat: 13.7563, lng: 100.5018 },
  "tunisia": { lat: 36.8065, lng: 10.1815 },
  "turkey": { lat: 41.0082, lng: 28.9784 },
  "uae": { lat: 25.2048, lng: 55.2708 },
  "ukraine": { lat: 50.4501, lng: 30.5234 },
  "uruguay": { lat: -34.9011, lng: -56.1645 },
  "usa": { lat: 38.9072, lng: -77.0369 },
  "vietnam": { lat: 21.0278, lng: 105.8342 },
};
