import { describe, expect, it } from "vitest";
import { computeVolumeProfile } from "../lib/chart-plugins/volume-profile/visible-range-volume-profile.ts";

describe("computeVolumeProfile", () => {
  it("returns null with no bars", () => {
    expect(computeVolumeProfile([], 10, 0.7)).toBeNull();
  });

  it("conserves total volume and splits up/down by candle direction", () => {
    const profile = computeVolumeProfile(
      [
        { open: 100, close: 110, low: 100, high: 110, volume: 50 },
        { open: 110, close: 100, low: 100, high: 110, volume: 30 },
      ],
      5,
      0.7,
    )!;
    const up = profile.rows.reduce((s, r) => s + r.up, 0);
    const down = profile.rows.reduce((s, r) => s + r.down, 0);
    expect(up).toBeCloseTo(50);
    expect(down).toBeCloseTo(30);
  });

  it("puts the POC where volume concentrates and the value area around it", () => {
    const profile = computeVolumeProfile(
      [
        { open: 100, close: 101, low: 100, high: 101, volume: 1 },
        { open: 150, close: 151, low: 150, high: 151, volume: 1000 },
        { open: 199, close: 200, low: 199, high: 200, volume: 1 },
      ],
      10,
      0.7,
    )!;
    const poc = profile.rows[profile.pocIndex]!;
    expect(poc.priceLow).toBeLessThanOrEqual(150);
    expect(poc.priceHigh).toBeGreaterThanOrEqual(151);
    expect(profile.valueAreaLow).toBeLessThanOrEqual(profile.pocIndex);
    expect(profile.valueAreaHigh).toBeGreaterThanOrEqual(profile.pocIndex);
  });

  it("handles a flat range without dividing by zero", () => {
    const profile = computeVolumeProfile(
      [{ open: 5, close: 5, low: 5, high: 5, volume: 10 }],
      4,
      0.7,
    )!;
    const total = profile.rows.reduce((s, r) => s + r.up + r.down, 0);
    expect(total).toBeCloseTo(10);
  });
});
