import { describe, expect, it } from "vitest";
import { indexShift } from "../pages/trading/useSyncedTimeScales.ts";

/** A stand-in series holding bars at the given epoch-second times. */
function series(times: number[]) {
  const bars = times.map((time) => ({ time, open: 1, high: 1, low: 1, close: 1 }));
  return { data: () => bars } as unknown as Parameters<typeof indexShift>[0];
}

const hourly = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => from + i * 3600);

describe("indexShift", () => {
  it("is zero for identical timelines", () => {
    const a = series(hourly(0, 100));
    expect(indexShift(a, a, 80)).toBe(0);
  });

  it("offsets by the extra history the follower holds", () => {
    // Same last bar; the follower has 50 more bars of history on the left.
    const leader = series(hourly(50 * 3600, 100));
    const follower = series(hourly(0, 150));
    expect(indexShift(leader, follower, 99)).toBe(50);
    expect(indexShift(leader, follower, 10)).toBe(50);
  });

  it("clamps a right edge in the margin past the last bar", () => {
    const leader = series(hourly(0, 100));
    const follower = series(hourly(0, 120));
    expect(indexShift(leader, follower, 110.4)).toBe(0);
  });

  it("aligns on the last follower bar at or before the leader's time", () => {
    // Follower is missing bars 40..59 (a market closure).
    const times = hourly(0, 100).filter((_, i) => i < 40 || i >= 60);
    const leader = series(hourly(0, 100));
    const follower = series(times);
    // Leader bar 50 falls in the gap: the follower's last bar before it is 39.
    expect(indexShift(leader, follower, 50)).toBe(39 - 50);
    // Leader bar 70 is follower bar 50.
    expect(indexShift(leader, follower, 70)).toBe(-20);
  });

  it("returns null while either chart is empty", () => {
    expect(indexShift(series([]), series(hourly(0, 5)), 3)).toBeNull();
    expect(indexShift(series(hourly(0, 5)), series([]), 3)).toBeNull();
  });
});
