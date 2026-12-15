import { describe, expect, it } from "vitest";
import { formatCountdown, secondsToCandleClose } from "../pages/trading/utils.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe("formatCountdown", () => {
  it("shows M:SS under an hour", () => {
    expect(formatCountdown(125)).toBe("2:05");
  });

  it("shows H:MM:SS under a day", () => {
    expect(formatCountdown(3 * 3600 + 4 * 60 + 5)).toBe("3:04:05");
  });

  it("shows Dd HH:MM from a day up", () => {
    expect(formatCountdown(4 * 86_400 + 13 * 3600 + 42 * 60 + 59)).toBe("4d 13:42");
  });

  it("clamps at zero", () => {
    expect(formatCountdown(0)).toBe("0:00");
    expect(formatCountdown(-5)).toBe("0:00");
  });
});

describe("secondsToCandleClose", () => {
  it("counts down to the live bar's own close", () => {
    // Weekly bar that opened on a Monday, which is not an epoch-aligned week.
    const open = Date.UTC(2026, 11, 14) / 1000;
    const now = Date.UTC(2026, 11, 15, 12);
    expect(secondsToCandleClose(now, 7 * DAY, open)).toBe((6 * DAY - 12 * HOUR) / 1000);
  });

  it("falls back to epoch buckets when the last bar is not the live one", () => {
    const now = Date.UTC(2026, 11, 15, 10, 7);
    const staleOpen = Date.UTC(2026, 11, 15, 9) / 1000;
    expect(secondsToCandleClose(now, 15 * MIN, staleOpen)).toBe((8 * MIN) / 1000);
    expect(secondsToCandleClose(now, 15 * MIN, null)).toBe((8 * MIN) / 1000);
  });
});
