import {
  travelDistanceKm,
  travelFatigueFactor,
  TRAVEL_FULL_KM,
  coordsForCity,
  coordsForCountry,
  resolveVenueCoords,
} from "./travel";

describe("travelDistanceKm", () => {
  it("returns 0 for identical points", () => {
    const p = { lat: 51.5, lng: -0.1 };
    expect(travelDistanceKm(p, p)).toBeCloseTo(0, 5);
  });

  it("computes London–Manchester ≈ 260 km", () => {
    // Great-circle London (51.5,-0.12) → Manchester (53.48,-2.24) ≈ 262 km
    const d = travelDistanceKm({ lat: 51.5, lng: -0.12 }, { lat: 53.48, lng: -2.24 });
    expect(d).not.toBeNull();
    expect(d!).toBeGreaterThan(240);
    expect(d!).toBeLessThan(290);
  });

  it("computes London–Moscow ≈ 2500 km", () => {
    const d = travelDistanceKm({ lat: 51.5, lng: -0.12 }, { lat: 55.75, lng: 37.6 });
    expect(d).not.toBeNull();
    expect(d!).toBeGreaterThan(2400);
    expect(d!).toBeLessThan(2600);
  });

  it("returns null for missing or invalid input", () => {
    expect(travelDistanceKm(null, { lat: 1, lng: 1 })).toBeNull();
    expect(travelDistanceKm({ lat: 1, lng: 1 }, undefined)).toBeNull();
    expect(travelDistanceKm({ lat: 999, lng: 1 }, { lat: 1, lng: 1 })).toBeNull();
    expect(travelDistanceKm({ lat: NaN, lng: 1 }, { lat: 1, lng: 1 })).toBeNull();
  });
});

describe("travelFatigueFactor", () => {
  it("is 0 for no/invalid distance", () => {
    expect(travelFatigueFactor(0)).toBe(0);
    expect(travelFatigueFactor(null)).toBe(0);
    expect(travelFatigueFactor(undefined)).toBe(0);
    expect(travelFatigueFactor(-50)).toBe(0);
    expect(travelFatigueFactor(NaN)).toBe(0);
  });

  it("scales linearly and saturates at 1", () => {
    expect(travelFatigueFactor(TRAVEL_FULL_KM / 2)).toBeCloseTo(0.5, 5);
    expect(travelFatigueFactor(TRAVEL_FULL_KM)).toBe(1);
    expect(travelFatigueFactor(TRAVEL_FULL_KM * 3)).toBe(1);
    expect(travelFatigueFactor(500)).toBeCloseTo(0.2, 5);
  });
});

describe("geo lookups", () => {
  it("resolves known cities case/accent-insensitively", () => {
    expect(coordsForCity("Manchester")).toEqual({ lat: 53.4831, lng: -2.2004 });
    expect(coordsForCity("MADRID")).toEqual({ lat: 40.4531, lng: -3.6883 });
    expect(coordsForCity("  munich ")).toEqual({ lat: 48.2188, lng: 11.6247 });
  });

  it("resolves country centroids", () => {
    expect(coordsForCountry("Spain")).toEqual({ lat: 40.4168, lng: -3.7038 });
    expect(coordsForCountry("PORTUGAL")).toEqual({ lat: 38.7223, lng: -9.1393 });
  });

  it("returns null for unknown places", () => {
    expect(coordsForCity("Nowhereville")).toBeNull();
    expect(coordsForCountry("Atlantis")).toBeNull();
  });
});

describe("resolveVenueCoords", () => {
  it("prefers explicit coordinates", () => {
    expect(
      resolveVenueCoords({ venue_lat: 10, venue_lng: 20, venue_city: "Madrid", venue_country: "Spain" })
    ).toEqual({ lat: 10, lng: 20 });
  });

  it("falls back to city then country", () => {
    expect(resolveVenueCoords({ venue_city: "Madrid", venue_country: "Spain" }))
      .toEqual({ lat: 40.4531, lng: -3.6883 });
    expect(resolveVenueCoords({ venue_city: "Unknownville", venue_country: "Spain" }))
      .toEqual({ lat: 40.4168, lng: -3.7038 });
    expect(resolveVenueCoords({ venue_city: null, venue_country: null })).toBeNull();
    expect(resolveVenueCoords(null)).toBeNull();
  });
});
