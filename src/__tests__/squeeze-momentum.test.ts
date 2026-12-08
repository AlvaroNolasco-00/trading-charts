import { describe, expect, it } from "vitest";
import { squeezeMomentum, type CandleData } from "../lib/indicators.ts";
import { paneLayout } from "../pages/trading/useIndicators.ts";

function bars(closes: number[], halfRange: (i: number) => number): CandleData[] {
  return closes.map((close, i) => ({
    time: 1_700_000_000 + i * 60,
    open: close,
    high: close + halfRange(i),
    low: close - halfRange(i),
    close,
  }));
}

describe("squeezeMomentum", () => {
  it("starts once both the bands and the linreg window are warm", () => {
    const out = squeezeMomentum(bars(Array.from({ length: 60 }, (_, i) => 100 + i), () => 1));
    // First value needs 2 * lengthKC - 1 = 39 bars.
    expect(out).toHaveLength(60 - 38);
    expect(out[0]!.time).toBe(1_700_000_000 + 38 * 60);
  });

  it("returns nothing for unusable periods", () => {
    expect(squeezeMomentum(bars([1, 2, 3], () => 1), 0)).toEqual([]);
  });

  it("reports squeeze on when closes barely move inside wide bars", () => {
    const closes = Array.from({ length: 50 }, (_, i) => 100 + (i % 2 === 0 ? 0.1 : -0.1));
    const out = squeezeMomentum(bars(closes, () => 5));
    expect(out.every((p) => p.squeeze === "on")).toBe(true);
  });

  it("reports squeeze off when a steady trend spreads closes far beyond the bar ranges", () => {
    // Steps of 1 keep the true range near 1, while the 20-bar close spread is ~5.8.
    const closes = Array.from({ length: 50 }, (_, i) => 100 + i);
    const out = squeezeMomentum(bars(closes, () => 0.1));
    expect(out.every((p) => p.squeeze === "off")).toBe(true);
  });

  it("is positive and rising in an accelerating uptrend", () => {
    const closes = Array.from({ length: 80 }, (_, i) => 100 + i * i * 0.05);
    const last = squeezeMomentum(bars(closes, () => 1)).at(-1)!;
    expect(last.value).toBeGreaterThan(0);
    expect(last.tone).toBe("upRising");
  });

  it("mirrors to negative and falling in an accelerating downtrend", () => {
    const closes = Array.from({ length: 80 }, (_, i) => 1000 - i * i * 0.05);
    const last = squeezeMomentum(bars(closes, () => 1)).at(-1)!;
    expect(last.value).toBeLessThan(0);
    expect(last.tone).toBe("downFalling");
  });
});

describe("paneLayout", () => {
  it("keeps the original layout with volume and no bands", () => {
    expect(paneLayout([], true).candles).toEqual({ top: 0.06, bottom: 0.18 });
  });

  it("gives the volume space back to the candles when volume is hidden", () => {
    expect(paneLayout([], false).candles.bottom).toBeLessThan(0.18);
    expect(paneLayout(["SQZMOM"], false).bands.SQZMOM!.bottom).toBeLessThan(
      paneLayout(["SQZMOM"], true).bands.SQZMOM!.bottom,
    );
  });

  it("puts DMI in the squeeze band when both are on", () => {
    for (const vol of [true, false]) {
      const both = paneLayout(["SQZMOM", "DMI"], vol);
      expect(both.bands.DMI).toEqual(both.bands.SQZMOM);
      // Sharing one slot leaves the candles as much room as a single band.
      expect(both.candles).toEqual(paneLayout(["SQZMOM"], vol).candles);
      expect(1 - both.candles.bottom).toBeLessThanOrEqual(both.bands.SQZMOM!.top);
    }
  });

  it("gives DMI the same band on its own", () => {
    expect(paneLayout(["DMI"], true).bands.DMI).toEqual(paneLayout(["SQZMOM"], true).bands.SQZMOM);
  });

  it("ignores indicators that do not take a band", () => {
    expect(paneLayout(["EMA", "RSI"], true)).toEqual(paneLayout([], true));
  });
});
