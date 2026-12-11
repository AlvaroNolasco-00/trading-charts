import { describe, expect, it } from "vitest";
import {
  barEndMs,
  closedInNewYork,
  filterSession,
  followsSession,
  formatDate,
  InputError,
  type MarketLike,
  normalizeTf,
  parseUntil,
  priceDecimals,
  resolveMarket,
  tfSeconds,
} from "../../server/market.ts";

describe("normalizeTf", () => {
  it("keeps ccxt names: 1m is a minute, 1M a month", () => {
    expect(normalizeTf("1m")).toBe("1m");
    expect(normalizeTf("1M")).toBe("1M");
    expect(normalizeTf("4h")).toBe("4h");
  });

  it("maps the trading repo aliases (S = semana)", () => {
    expect(normalizeTf("1s")).toBe("1w");
    expect(normalizeTf("S")).toBe("1w");
    expect(normalizeTf("W")).toBe("1w");
    expect(normalizeTf("D")).toBe("1d");
    expect(normalizeTf("4H")).toBe("4h");
    expect(normalizeTf("1mes")).toBe("1M");
  });

  it("rejects unknown timeframes", () => {
    expect(() => normalizeTf("7x")).toThrow(InputError);
  });
});

describe("tfSeconds / barEndMs", () => {
  it("computes bar lengths", () => {
    expect(tfSeconds("4h")).toBe(14_400);
    expect(tfSeconds("1w")).toBe(604_800);
  });

  it("ends a month bar on the 1st of the next month (UTC)", () => {
    expect(barEndMs(Date.UTC(2026, 11, 1), "1M")).toBe(Date.UTC(2027, 0, 1));
    expect(barEndMs(1000, "1h")).toBe(1000 + 3_600_000);
  });
});

describe("resolveMarket", () => {
  const markets: Record<string, MarketLike> = Object.fromEntries(
    [
      { symbol: "BTC/USDT", id: "BTCUSDT", base: "BTC", quote: "USDT", type: "spot" },
      { symbol: "BTC/USDC", id: "BTCUSDC", base: "BTC", quote: "USDC", type: "spot" },
      { symbol: "BTC/USDT:USDT", id: "BTC-USDT", base: "BTC", quote: "USDT", type: "swap", linear: true },
      { symbol: "BTC/USD:BTC", id: "BTCUSD_PERP", base: "BTC", quote: "USD", type: "swap", linear: false },
      { symbol: "NCCOGOLD2USD/USDT:USDT", id: "NCCOGOLD2USD-USDT", base: "NCCOGOLD2USD", quote: "USDT", type: "swap", linear: true },
      { symbol: "NCSKGOOGL2USD/USDT:USDT", id: "NCSKGOOGL2USD-USDT", base: "NCSKGOOGL2USD", quote: "USDT", type: "swap", linear: true },
      { symbol: "OLD/USDT", id: "OLDUSDT", base: "OLD", quote: "USDT", type: "spot", active: false },
    ].map((m) => [m.symbol, m as MarketLike]),
  );

  it("prefers spot, then USDT quote", () => {
    expect(resolveMarket(markets, "BTCUSDT").symbol).toBe("BTC/USDT");
    expect(resolveMarket(markets, "btc/usdt").symbol).toBe("BTC/USDT");
  });

  it("takes the linear perpetual for a .P pair or futuros", () => {
    expect(resolveMarket(markets, "BTCUSDT.P").symbol).toBe("BTC/USDT:USDT");
    expect(resolveMarket(markets, "BTCUSDT", "futuros").symbol).toBe("BTC/USDT:USDT");
  });

  it("finds gold and stock perpetuals through aliases and NCSK bases", () => {
    expect(resolveMarket(markets, "XAUUSD").symbol).toBe("NCCOGOLD2USD/USDT:USDT");
    expect(resolveMarket(markets, "GOOGL").symbol).toBe("NCSKGOOGL2USD/USDT:USDT");
  });

  it("honours an exact symbol and rejects unknown or inactive pairs", () => {
    expect(resolveMarket(markets, "anything", "auto", "BTC/USD:BTC").id).toBe("BTCUSD_PERP");
    expect(() => resolveMarket(markets, "x", "auto", "NOPE/USDT")).toThrow(InputError);
    expect(() => resolveMarket(markets, "FOOUSDT")).toThrow(InputError);
    expect(() => resolveMarket(markets, "OLDUSDT")).toThrow(InputError);
  });
});

describe("New York session", () => {
  // December 2026: New York is UTC-5. 9 = Wed, 11 = Fri, 12 = Sat, 13 = Sun.
  const ny = (day: number, h: number, m = 0) => Date.UTC(2026, 11, day, h + 5, m);

  it("knows which symbols follow the session", () => {
    expect(followsSession("XAU/USDT")).toBe(true);
    expect(followsSession("NCCOGOLD2USD")).toBe(true);
    expect(followsSession("BTC/USDT")).toBe(false);
  });

  it("is closed from Friday 17:00 to Sunday 18:00 and 17:00-18:00 daily", () => {
    expect(closedInNewYork(ny(9, 10))).toBe(false);
    expect(closedInNewYork(ny(9, 17, 30))).toBe(true);
    expect(closedInNewYork(ny(11, 16))).toBe(false);
    expect(closedInNewYork(ny(11, 17))).toBe(true);
    expect(closedInNewYork(ny(12, 12))).toBe(true);
    expect(closedInNewYork(ny(13, 17, 59))).toBe(true);
    expect(closedInNewYork(ny(13, 18, 30))).toBe(false);
  });

  it("drops closed hourly bars and leaves weekly bars alone", () => {
    // Friday 15:00 to Sunday 18:00 New York, hourly: 52 bars.
    const bars = Array.from({ length: 52 }, (_, i) => ({ ts: ny(11, 15) + i * 3_600_000 }));
    const { bars: kept, removed } = filterSession(bars, 3600);
    // Open only: Friday 15:00 and 16:00, then Sunday 18:00.
    expect(kept.map((b) => b.ts)).toEqual([ny(11, 15), ny(11, 16), ny(13, 18)]);
    expect(removed).toBe(49);
    expect(filterSession(bars, 604_800).removed).toBe(0);
  });
});

describe("formatting", () => {
  it("formats UTC days and price decimals like capturar.py", () => {
    expect(formatDate(Date.UTC(2026, 0, 2, 3, 4), true)).toBe("2026-01-02 03:04");
    expect(priceDecimals(64_859.57)).toBe(2);
    expect(priceDecimals(0.5)).toBe(4);
    expect(priceDecimals(0.0123)).toBe(6);
  });

  it("parses local dates and rejects garbage", () => {
    expect(parseUntil("2026-12-08 10:30")).toBe(new Date(2026, 11, 8, 10, 30).getTime());
    expect(() => parseUntil("ayer")).toThrow(InputError);
  });
});
