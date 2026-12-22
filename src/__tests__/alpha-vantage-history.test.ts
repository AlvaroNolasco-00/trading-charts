import { afterEach, describe, expect, it, vi } from "vitest";
import { parseAlphaVantageWeekly, type AlphaVantageWeek } from "../../examples/binance-adapter/alpha-vantage";
import { createBinanceMarketData } from "../../examples/binance-adapter/binance-adapter";
import { safeStorage } from "../lib/safe-storage";

const week = (open: number, high: number, low: number, close: number, adjusted: number): AlphaVantageWeek => ({
  "1. open": String(open),
  "2. high": String(high),
  "3. low": String(low),
  "4. close": String(close),
  "5. adjusted close": String(adjusted),
  "6. volume": "100",
});

describe("parseAlphaVantageWeekly", () => {
  it("adjusts for a mid-week split, but not for dividends", () => {
    const bars = parseAlphaVantageWeekly({
      // Before a 4:1 split, with a dividend between these two weeks.
      "2021-07-09": week(780, 800, 760, 800, 198),
      "2021-07-16": week(800, 820, 700, 720, 180),
      // The split happened on Tuesday: Monday's prices are on the old scale.
      "2021-07-23": week(750, 760, 180, 195, 195),
    });
    expect(bars.map((b) => [b.open, b.high, b.low, b.close])).toEqual([
      [195, 200, 190, 200],
      [200, 205, 175, 180],
      [187.5, 190, 180, 195],
    ]);
    expect(bars.map((b) => b.volume)).toEqual([400, 400, 100]);
  });
});

describe("stock history with the user's own key", () => {
  const LISTED = Date.UTC(2026, 2, 23); // a Monday
  const series = { "Weekly Adjusted Time Series": { "2026-03-20": week(10, 12, 9, 11, 11) } };
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

  afterEach(() => {
    for (const key of ["oc-alphavantage-key", "oc-history-NVDA"]) safeStorage.removeItem(key);
    info.mockClear();
    warn.mockClear();
  });

  function setup(remote: () => Response = () => Response.json(series)) {
    const remoteUrls: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/history/")) return new Response("", { status: 404 });
      if (url.includes("alphavantage")) {
        remoteUrls.push(url);
        return remote();
      }
      const end = new URL(url).searchParams.get("endTime");
      return Response.json(end ? [] : [[LISTED, "20", "21", "19", "20", "1"]]);
    }) as unknown as typeof fetch;
    const data = createBinanceMarketData({ symbols: ["NVDA"], fetchImpl, historyBaseUrl: "/history" });
    return { data, remoteUrls };
  }
  const weekly = { symbol: "NVDA", timeframe: "1w", limit: 300 };

  it("asks for nothing without a key", async () => {
    const { data, remoteUrls } = setup();
    expect(await data.getCandles(weekly)).toHaveLength(1);
    expect(remoteUrls).toEqual([]);
  });

  it("checks and saves a key, then serves weekly bars from one download", async () => {
    const { data, remoteUrls } = setup();
    await data.historyKey!.set(" SECRET ");
    expect(await data.historyKey!.isSet()).toBe(true);

    const candles = await data.getCandles(weekly);
    expect(candles.map((c) => [c.time, c.source])).toEqual([
      [LISTED / 1000 - 7 * 86_400, "NVDA stock"],
      [LISTED / 1000, undefined],
    ]);
    // Daily history is not available on the free tier.
    expect(await data.getCandles({ ...weekly, timeframe: "1d" })).toHaveLength(1);
    expect(remoteUrls).toHaveLength(1);
    expect(remoteUrls[0]).toContain("apikey=SECRET");

    await data.historyKey!.set("");
    expect(await data.historyKey!.isSet()).toBe(false);
  });

  it("rejects a key that returns no data, without repeating it back", async () => {
    const { data } = setup(() => Response.json({ Information: "Your key SECRET is over the limit" }));
    const error = await data.historyKey!.set("SECRET").catch((e: Error) => e.message);
    expect(error).toContain("Alpha Vantage sent no history");
    expect(error).not.toContain("SECRET");
    expect(await data.historyKey!.isSet()).toBe(false);
  });
});
