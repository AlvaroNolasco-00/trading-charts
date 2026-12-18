import { describe, expect, it } from "vitest";
import { fetchCandles, fetchProfile, parseSuppliedBars } from "../../server/data.ts";
import { InputError } from "../../server/market.ts";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 5); // a Monday

function daily(n: number, from = T0): number[][] {
  return Array.from({ length: n }, (_, i) => [from + i * DAY, 100 + i, 101 + i, 99 + i, 100.5 + i, 10]);
}

describe("parseSuppliedBars", () => {
  it("sorts, drops duplicates and non-finite bars", () => {
    const bars = parseSuppliedBars(
      [
        [2000, 1, 2, 0.5, 1.5, 3],
        [1000, 1, 2, 0.5, 1.5, 3],
        [1000, 9, 9, 9, 9, 9],
        [3000, NaN, 2, 0.5, 1.5, 3],
      ],
      "barras",
    );
    expect(bars.map((b) => b.ts)).toEqual([1000, 2000]);
    expect(bars[0]!.open).toBe(9); // the last duplicate wins
  });

  it("reads a missing volume as 0 and rejects short rows", () => {
    expect(parseSuppliedBars([[1, 1, 2, 0.5, 1.5]], "barras")[0]!.volume).toBe(0);
    expect(() => parseSuppliedBars([[1, 1, 2]], "barras")).toThrow(InputError);
    expect(() => parseSuppliedBars("x", "barras")).toThrow(InputError);
  });
});

describe("fetchCandles with supplied bars", () => {
  it("uses the body candles without any download and keeps visible + warm-up", async () => {
    const mc = await fetchCandles({
      exchange: "yahoo",
      par: "NVDA",
      tf: "1d",
      velas: 50,
      barras: daily(500),
      hasta: "2030-01-01",
      origen: { exchange: "yahoo", simbolo: "NVDA", mercado: "spot" },
    });
    expect(mc.exchange).toBe("yahoo");
    expect(mc.symbol).toBe("NVDA");
    expect(mc.market).toBe("spot");
    expect(mc.bars).toHaveLength(350);
    expect(mc.bars[349]!.ts).toBe(T0 + 499 * DAY);
    expect(mc.lastOpen).toBe(false);
    expect(mc.removedBySession).toBe(0);
  });

  it("cuts at hasta and marks the last candle open when it has not closed", async () => {
    const hasta = new Date(T0 + 10.5 * DAY).toISOString();
    const mc = await fetchCandles({ exchange: "oanda", par: "XAUUSD", tf: "1d", barras: daily(20), hasta });
    expect(mc.bars[mc.bars.length - 1]!.ts).toBe(T0 + 10 * DAY);
    expect(mc.lastOpen).toBe(true);
  });

  it("flags a session already applied by the caller", async () => {
    const mc = await fetchCandles({
      exchange: "oanda",
      par: "XAUUSD",
      tf: "1d",
      barras: daily(20),
      origen: { sesion_aplicada: true, mercado: "spot" },
    });
    expect(mc.session).toBe(true);
    expect(mc.removedBySession).toBe(0);
  });

  it("rejects an empty or invalid barras", async () => {
    await expect(fetchCandles({ exchange: "yahoo", par: "NVDA", tf: "1d", barras: [] })).rejects.toThrow(InputError);
    await expect(fetchCandles({ exchange: "yahoo", par: "NVDA", tf: "1d", barras: "x" as never })).rejects.toThrow(InputError);
  });
});

describe("fetchProfile with supplied bars", () => {
  it("spreads the volume with barras_perfil, no download", async () => {
    const hourly = Array.from({ length: 24 * 40 }, (_, i) => [T0 + i * 3_600_000, 100, 101, 99, 100.5, 1]);
    const mc = await fetchCandles({
      exchange: "yahoo",
      par: "NVDA",
      tf: "1d",
      velas: 10,
      barras: daily(40),
      barras_perfil: hourly,
      hasta: "2030-01-01",
    });
    const p = await fetchProfile(mc, 30);
    expect(p.tf).toBe("1h");
    expect(p.warning).toBeUndefined();
    expect(p.bars.length).toBeGreaterThan(24 * 20);
  });

  it("falls back to the chart bars with a warning when barras_perfil is missing", async () => {
    const mc = await fetchCandles({ exchange: "yahoo", par: "NVDA", tf: "1d", barras: daily(40), hasta: "2030-01-01" });
    const p = await fetchProfile(mc, 30);
    expect(p.tf).toBe("1d");
    expect(p.warning).toMatch(/barras_perfil/);
  });
});
