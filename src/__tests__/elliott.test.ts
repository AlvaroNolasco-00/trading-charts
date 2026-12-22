import { describe, expect, it } from "vitest";
import { elliottRatios, elliottViolations, type WavePoint, withPoints } from "../lib/elliott.ts";

function wave(...prices: number[]): WavePoint[] {
  return prices.map((price, i) => ({ time: 1_700_000_000 + i * 3600, price }));
}

/** Mirror a bullish count into a bearish one. */
function flip(points: WavePoint[]): WavePoint[] {
  return points.map((p) => ({ ...p, price: 1000 - p.price }));
}

const broken = (points: WavePoint[]) => elliottViolations(points, "impulse").map((v) => v.index);

describe("elliottRatios", () => {
  it("measures each impulse wave against its reference wave", () => {
    // Waves: 100, 50, 200, 100, 100 long.
    expect(elliottRatios(wave(100, 200, 150, 350, 250, 350), "impulse")).toEqual([
      null,
      null,
      0.5,
      2,
      0.5,
      1,
    ]);
  });

  it("measures B and C against A", () => {
    expect(elliottRatios(wave(200, 100, 160, 30), "abc")).toEqual([null, null, 0.6, 1.3]);
  });

  it("returns no ratio when the reference wave is flat", () => {
    expect(elliottRatios(wave(100, 100, 120), "impulse")[2]).toBeNull();
  });
});

describe("elliottViolations", () => {
  const clean = wave(100, 200, 150, 350, 250, 400);

  it("accepts a valid impulse, rising or falling", () => {
    expect(broken(clean)).toEqual([]);
    expect(broken(flip(clean))).toEqual([]);
  });

  it("flags wave 2 passing the start of wave 1", () => {
    const points = wave(100, 200, 90);
    expect(broken(points)).toEqual([2]);
    expect(broken(flip(points))).toEqual([2]);
  });

  it("flags wave 4 entering wave 1", () => {
    const points = wave(100, 200, 150, 350, 190);
    expect(broken(points)).toEqual([4]);
    expect(broken(flip(points))).toEqual([4]);
  });

  it("flags wave 3 only when it is shorter than both 1 and 5", () => {
    // Waves 1, 3, 5 are 100, 80, 120 long.
    const points = wave(100, 200, 180, 260, 220, 340);
    expect(broken(points)).toEqual([3]);
    expect(broken(flip(points))).toEqual([3]);
    // Wave 5 (50) is the shortest one here.
    expect(broken(wave(100, 200, 180, 260, 220, 270))).toEqual([]);
  });

  it("never flags a correction", () => {
    expect(elliottViolations(wave(100, 200, 90, 250), "abc")).toEqual([]);
  });
});

describe("withPoints", () => {
  it("mirrors the first pivot onto price and time", () => {
    const moved = withPoints({ price: 1, time: 1 }, wave(120, 130));
    expect(moved).toMatchObject({ price: 120, time: 1_700_000_000 });
  });
});
