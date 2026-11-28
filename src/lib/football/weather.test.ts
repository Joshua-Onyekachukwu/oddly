import { goalWeatherIndex, wmoWeatherDescription } from "./weather";

describe("wmoWeatherDescription", () => {
  it("maps known WMO codes", () => {
    expect(wmoWeatherDescription(0)).toBe("clear");
    expect(wmoWeatherDescription(3)).toBe("overcast");
    expect(wmoWeatherDescription(61)).toBe("slight_rain");
    expect(wmoWeatherDescription(65)).toBe("heavy_rain");
    expect(wmoWeatherDescription(95)).toBe("thunderstorm");
  });

  it("returns unknown for missing/unmapped codes", () => {
    expect(wmoWeatherDescription(null)).toBe("unknown");
    expect(wmoWeatherDescription(undefined)).toBe("unknown");
    expect(wmoWeatherDescription(999)).toBe("unknown");
  });
});

describe("goalWeatherIndex", () => {
  it("returns null with no usable inputs", () => {
    expect(goalWeatherIndex(null)).toBeNull();
    expect(goalWeatherIndex({})).toBeNull();
    expect(goalWeatherIndex({ temp_c: null, precipitation_mm: null })).toBeNull();
  });

  it("is ~1.0 for ideal conditions", () => {
    const idx = goalWeatherIndex({ temp_c: 18, precipitation_mm: 0, wind_kmh: 10, weather_code: 1 });
    expect(idx).toBe(1);
  });

  it("suppresses for heavy rain", () => {
    const dry = goalWeatherIndex({ temp_c: 18, precipitation_mm: 0, wind_kmh: 10 });
    const wet = goalWeatherIndex({ temp_c: 18, precipitation_mm: 12, wind_kmh: 10 });
    expect(wet!).toBeLessThan(dry!);
    expect(wet!).toBeLessThanOrEqual(0.85);
  });

  it("suppresses for high wind", () => {
    const calm = goalWeatherIndex({ temp_c: 18, precipitation_mm: 0, wind_kmh: 10 });
    const windy = goalWeatherIndex({ temp_c: 18, precipitation_mm: 0, wind_kmh: 60 });
    expect(windy!).toBeLessThan(calm!);
  });

  it("suppresses for extreme heat and cold", () => {
    const mild = goalWeatherIndex({ temp_c: 15 });
    const hot = goalWeatherIndex({ temp_c: 38 });
    const cold = goalWeatherIndex({ temp_c: -8 });
    expect(hot!).toBeLessThan(mild!);
    expect(cold!).toBeLessThan(mild!);
  });

  it("suppresses for thunderstorms/severe codes", () => {
    const fair = goalWeatherIndex({ temp_c: 18, weather_code: 1 });
    const storm = goalWeatherIndex({ temp_c: 18, weather_code: 95 });
    expect(storm!).toBeLessThan(fair!);
    expect(storm!).toBeCloseTo(0.9, 2);
  });

  it("never leaves [0,1] even under stacked penalties", () => {
    const idx = goalWeatherIndex({ temp_c: -20, precipitation_mm: 100, wind_kmh: 120, weather_code: 99 });
    expect(idx!).toBeGreaterThanOrEqual(0);
    expect(idx!).toBeLessThanOrEqual(1);
  });
});
