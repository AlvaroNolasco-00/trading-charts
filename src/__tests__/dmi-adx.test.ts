import { describe, expect, it } from "vitest";
import { dmiAdx, type CandleData } from "../lib/indicators.ts";

function candles(n: number, step: number): CandleData[] {
  return Array.from({ length: n }, (_, i) => {
    const mid = 100 + i * step;
    return { time: 1_700_000_000 + i * 60, open: mid, high: mid + 1, low: mid - 1, close: mid };
  });
}

describe("dmiAdx", () => {
  it("starts DI after diLength bars and ADX after a further adxSmoothing - 1", () => {
    const out = dmiAdx(candles(60, 1), 14, 14);
    expect(out.plusDI).toHaveLength(60 - 14);
    expect(out.minusDI).toHaveLength(60 - 14);
    expect(out.adx).toHaveLength(60 - 14 - 13);
    expect(out.adx[0]!.time).toBe(1_700_000_000 + 27 * 60);
  });

  it("reads a clean uptrend as +DI only, with ADX at 100", () => {
    const out = dmiAdx(candles(60, 1));
    expect(out.minusDI.at(-1)!.value).toBe(0);
    expect(out.plusDI.at(-1)!.value).toBeGreaterThan(0);
    expect(out.adx.at(-1)!.value).toBeCloseTo(100);
  });

  it("mirrors in a downtrend", () => {
    const out = dmiAdx(candles(60, -1));
    expect(out.plusDI.at(-1)!.value).toBe(0);
    expect(out.minusDI.at(-1)!.value).toBeGreaterThan(0);
  });

  it("matches a hand-computed +DI on a constant step", () => {
    // Each bar: +DM = step, TR = max(2, |high - prevClose| = step + 1) = 2 for step 1.
    // rma of constants is the constant, so +DI = 100 * 1 / 2 = 50.
    const out = dmiAdx(candles(40, 1));
    expect(out.plusDI.at(-1)!.value).toBeCloseTo(50);
  });

  it("keeps ADX low when the market goes nowhere", () => {
    const flat = Array.from({ length: 80 }, (_, i) => {
      const mid = 100 + (i % 2 === 0 ? 1 : -1);
      return { time: 1_700_000_000 + i * 60, open: mid, high: mid + 1, low: mid - 1, close: mid };
    });
    expect(dmiAdx(flat).adx.at(-1)!.value).toBeLessThan(23);
  });

  it("returns empty series for unusable input", () => {
    expect(dmiAdx(candles(1, 1)).adx).toEqual([]);
    expect(dmiAdx(candles(60, 1), 0).plusDI).toEqual([]);
  });
});
