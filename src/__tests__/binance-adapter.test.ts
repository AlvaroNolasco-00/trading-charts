import { describe, expect, it, vi } from "vitest";
import { dailyToWeekly, hourlyToFourHour } from "../../examples/binance-adapter/stock-history";
import { findHistorySourceBoundary } from "../lib/chart-plugins/history-source/history-source";
import {
  buildKlineUrl,
  buildStreamUrl,
  createBinanceMarketData,
  fromBinancePair,
  klineFrameToEvent,
  klineStreamName,
  klineToCandle,
  toBinancePair,
  type BinanceKline,
} from "../../examples/binance-adapter/binance-adapter";

const KLINE: BinanceKline = [
  1_700_000_040_000, "42000.10", "42100.50", "41950.00", "42050.25", "12.5", 0,
];

describe("binance symbol mapping", () => {
  it("maps display names to Binance pairs and back", () => {
    expect(toBinancePair("BTCUSD")).toBe("BTCUSDT");
    expect(fromBinancePair("BTCUSDT")).toBe("BTCUSD");
    expect(fromBinancePair("btcusdt")).toBe("BTCUSD");
  });

  it("returns null for an unknown symbol instead of guessing", () => {
    expect(toBinancePair("NOPEUSD")).toBeNull();
    expect(fromBinancePair("NOPEUSDT")).toBeNull();
  });
});

describe("klineToCandle", () => {
  it("converts strings to numbers and ms to seconds", () => {
    expect(klineToCandle(KLINE)).toEqual({
      time: 1_700_000_040,
      open: 42_000.1,
      high: 42_100.5,
      low: 41_950,
      close: 42_050.25,
      volume: 12.5,
    });
  });

  it("produces a second-precision timestamp the chart can use", () => {
    expect(klineToCandle(KLINE).time).toBeLessThan(1e11);
  });
});

describe("buildKlineUrl", () => {
  it("passes the paging window through", () => {
    const url = buildKlineUrl({ symbol: "ETHUSD", timeframe: "1h", fromMs: 1000, toMs: 2000 })!;
    expect(url).toContain("symbol=ETHUSDT");
    expect(url).toContain("interval=1h");
    expect(url).toContain("startTime=1000");
    // Binance treats endTime as inclusive; the contract's toMs is exclusive.
    expect(url).toContain("endTime=1999");
  });

  it("clamps limit to the 1000-bar API cap", () => {
    expect(buildKlineUrl({ symbol: "BTCUSD", timeframe: "1m", limit: 99_999 })).toContain(
      "limit=1000",
    );
  });

  it("refuses unknown symbols and intervals", () => {
    expect(buildKlineUrl({ symbol: "NOPE", timeframe: "1m" })).toBeNull();
    expect(buildKlineUrl({ symbol: "BTCUSD", timeframe: "7s" })).toBeNull();
  });

  it("sends futures-only markets to the futures API", () => {
    expect(buildKlineUrl({ symbol: "XAUUSD", timeframe: "1h" })).toMatch(
      /^https:\/\/fapi\.binance\.com\/fapi\/v1\/klines\?symbol=XAUUSDT&/,
    );
  });
});

describe("buildStreamUrl", () => {
  it("builds a combined book-ticker stream", () => {
    expect(buildStreamUrl(["BTCUSD", "ETHUSD"])).toBe(
      "wss://stream.binance.com:9443/stream?streams=btcusdt@bookTicker/ethusdt@bookTicker",
    );
  });

  it("keeps each market's symbols on its own host", () => {
    expect(buildStreamUrl(["BTCUSD", "XAUUSD"])).toBe(
      "wss://stream.binance.com:9443/stream?streams=btcusdt@bookTicker",
    );
    expect(buildStreamUrl(["BTCUSD", "XAUUSD"], "futures")).toBe(
      "wss://fstream.binance.com/public/stream?streams=xauusdt@bookTicker",
    );
  });
});

describe("createBinanceMarketData with spot and futures symbols", () => {
  it("opens one socket per market and reports connected only when both are", async () => {
    const sockets: Array<{
      url: string;
      onopen: (() => void) | null;
      onmessage: ((e: { data: string }) => void) | null;
    }> = [];
    class FakeSocket {
      onopen: (() => void) | null = null;
      onmessage: ((e: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;
      close = vi.fn();
      constructor(public url: string) {
        sockets.push(this);
      }
    }
    const source = createBinanceMarketData({
      symbols: ["BTCUSD", "XAUUSD"],
      webSocketImpl: FakeSocket as unknown as typeof WebSocket,
    });

    const symbols = await source.getSymbols();
    expect(symbols.map((s) => [s.name, s.category])).toEqual([
      ["BTCUSD", "CRYPTO"],
      ["XAUUSD", "COMMODITIES"],
    ]);

    const states: string[] = [];
    const seen: unknown[] = [];
    source.onConnectionChange?.((s) => states.push(s));
    source.subscribe((e) => seen.push(e));
    source.connect?.();
    expect(sockets.map((s) => s.url)).toEqual([
      "wss://stream.binance.com:9443/stream?streams=btcusdt@bookTicker",
      "wss://fstream.binance.com/public/stream?streams=xauusdt@bookTicker",
    ]);

    sockets[0]!.onopen?.();
    expect(source.getConnectionState?.()).toBe("connecting");
    sockets[1]!.onopen?.();
    expect(states).toEqual(["disconnected", "connecting", "connected"]);

    sockets[1]!.onmessage?.({
      data: JSON.stringify({ data: { s: "XAUUSDT", b: "3792.22", a: "3792.23" } }),
    });
    expect(seen).toEqual([
      { type: "tick", symbol: "XAUUSD", bid: 3792.22, ask: 3792.23, timestamp: expect.any(Number) },
    ]);

    source.disconnect?.();
    expect(source.getConnectionState?.()).toBe("disconnected");
  });
});

describe("createBinanceMarketData", () => {
  it("maps klines into candles through the injected fetch", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [KLINE],
    }) as unknown as typeof fetch;

    const source = createBinanceMarketData({ symbols: ["BTCUSD"], fetchImpl });
    const candles = await source.getCandles({ symbol: "BTCUSD", timeframe: "1m", limit: 1 });

    expect(candles).toHaveLength(1);
    expect(candles[0]?.close).toBe(42_050.25);
  });

  it("surfaces a failed request rather than returning empty data", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 418,
      statusText: "I'm a teapot",
    }) as unknown as typeof fetch;

    const source = createBinanceMarketData({ symbols: ["BTCUSD"], fetchImpl });
    await expect(
      source.getCandles({ symbol: "BTCUSD", timeframe: "1m" }),
    ).rejects.toThrow(/418/);
  });

  it("reports only the symbols it was configured with", async () => {
    const source = createBinanceMarketData({ symbols: ["BTCUSD", "ETHUSD"] });
    const symbols = await source.getSymbols();
    expect(symbols.map((s) => s.name)).toEqual(["BTCUSD", "ETHUSD"]);
    for (const s of symbols) expect(s.tickSize).toBeGreaterThan(0);
  });

  it("delivers ticks from socket frames and stops after unsubscribe", async () => {
    const sockets: FakeSocket[] = [];
    class FakeSocket {
      onopen: (() => void) | null = null;
      onmessage: ((e: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;
      close = vi.fn();
      constructor(public url: string) {
        sockets.push(this);
      }
    }

    const source = createBinanceMarketData({
      symbols: ["BTCUSD"],
      webSocketImpl: FakeSocket as unknown as typeof WebSocket,
    });

    const seen: unknown[] = [];
    const unsubscribe = source.subscribe((e) => seen.push(e));
    source.connect?.();
    sockets[0]!.onopen?.();

    sockets[0]!.onmessage?.({
      data: JSON.stringify({ stream: "btcusdt@bookTicker", data: { s: "BTCUSDT", b: "100.5", a: "100.7" } }),
    });
    expect(seen).toEqual([
      { type: "tick", symbol: "BTCUSD", bid: 100.5, ask: 100.7, timestamp: expect.any(Number) },
    ]);

    unsubscribe();
    sockets[0]!.onmessage?.({
      data: JSON.stringify({ stream: "btcusdt@bookTicker", data: { s: "BTCUSDT", b: "1", a: "2" } }),
    });
    expect(seen).toHaveLength(1);
  });

  it("ignores malformed frames without tearing down the stream", () => {
    class FakeSocket {
      onopen: (() => void) | null = null;
      onmessage: ((e: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;
      close = vi.fn();
      static last: FakeSocket | null = null;
      constructor() {
        FakeSocket.last = this;
      }
    }
    const source = createBinanceMarketData({
      symbols: ["BTCUSD"],
      webSocketImpl: FakeSocket as unknown as typeof WebSocket,
    });
    source.subscribe(() => {});
    source.connect?.();
    expect(() => FakeSocket.last!.onmessage?.({ data: "not json" })).not.toThrow();
  });

  it("tracks connection state through the socket lifecycle", () => {
    class FakeSocket {
      onopen: (() => void) | null = null;
      onmessage: (() => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;
      close = vi.fn();
      static last: FakeSocket | null = null;
      constructor() {
        FakeSocket.last = this;
      }
    }
    const source = createBinanceMarketData({
      symbols: ["BTCUSD"],
      webSocketImpl: FakeSocket as unknown as typeof WebSocket,
    });

    const states: string[] = [];
    source.onConnectionChange?.((s) => states.push(s));
    source.connect?.();
    FakeSocket.last!.onopen?.();
    source.disconnect?.();

    expect(states).toEqual(["disconnected", "connecting", "connected", "disconnected"]);
  });
});

describe("createBinanceMarketData with a Binance Alpha symbol", () => {
  const respond = (data: unknown) =>
    ({ ok: true, json: async () => ({ code: "000000", data }) }) as unknown as Response;

  it("unwraps klines with string timestamps", async () => {
    const fetchImpl = vi.fn(async () =>
      respond([["1796000400000", "149.0", "149.0", "148.97", "148.97", "1.0"]]),
    );
    const source = createBinanceMarketData({
      symbols: ["NVDAONUSD"],
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const candles = await source.getCandles({ symbol: "NVDAONUSD", timeframe: "1h" });
    expect(candles).toEqual([
      { time: 1796000400, open: 149, high: 149, low: 148.97, close: 148.97, volume: 1 },
    ]);
    expect(String((fetchImpl.mock.calls[0] as unknown[])[0])).toContain(
      "alpha-trade/klines?symbol=ALPHA_692USDT",
    );
  });

  it("polls the order book for ticks until disconnected", async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi.fn(async () =>
        respond({ bids: [["138.22", "5"]], asks: [["138.52", "5"]] }),
      );
      const source = createBinanceMarketData({
        symbols: ["NVDAONUSD"],
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });
      const seen: unknown[] = [];
      source.subscribe((e) => seen.push(e));

      source.connect?.();
      await vi.advanceTimersByTimeAsync(0);
      expect(source.getConnectionState?.()).toBe("connected");
      expect(seen).toEqual([
        { type: "tick", symbol: "NVDAONUSD", bid: 138.22, ask: 138.52, timestamp: expect.any(Number) },
      ]);

      await vi.advanceTimersByTimeAsync(3_000);
      expect(seen).toHaveLength(2);

      source.disconnect?.();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(seen).toHaveLength(2);
      expect(source.getConnectionState?.()).toBe("disconnected");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("createBinanceMarketData live klines", () => {
  const KLINE_FRAME = {
    t: 1_700_000_000_000,
    s: "BTCUSDT",
    i: "4h",
    o: "42000",
    h: "42500",
    l: "41800",
    c: "42300",
    v: "1234.5",
  };

  function setup(symbols = ["BTCUSD", "ETHUSD"]) {
    const sockets: FakeSocket[] = [];
    class FakeSocket {
      onopen: (() => void) | null = null;
      onmessage: ((e: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;
      close = vi.fn();
      send = vi.fn();
      constructor(public url: string) {
        sockets.push(this);
      }
    }
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, json: async () => [KLINE] }) as unknown as typeof fetch;
    const source = createBinanceMarketData({
      symbols,
      fetchImpl,
      webSocketImpl: FakeSocket as unknown as typeof WebSocket,
    });
    const sent = (i = 0) =>
      sockets[i]!.send.mock.calls.map(([raw]) => JSON.parse(String(raw)) as { method: string; params: string[] });
    return { source, sockets, sent };
  }

  it("names kline streams the way Binance expects", () => {
    expect(klineStreamName("BTCUSDT", "4h")).toBe("btcusdt@kline_4h");
  });

  it("maps a kline frame to a candle event with its volume", () => {
    expect(klineFrameToEvent(KLINE_FRAME)).toEqual({
      type: "candle",
      symbol: "BTCUSD",
      timeframe: "4h",
      open: 42_000,
      high: 42_500,
      low: 41_800,
      close: 42_300,
      volume: 1234.5,
      timestamp: 1_700_000_000,
    });
    expect(klineFrameToEvent({ ...KLINE_FRAME, s: "NOPEUSDT" })).toBeNull();
    expect(klineFrameToEvent({ ...KLINE_FRAME, v: "x" })).toBeNull();
  });

  it("subscribes the charted kline once the socket is open, and not for scroll-back pages", async () => {
    const { source, sockets, sent } = setup();
    source.connect?.();
    await source.getCandles({ symbol: "BTCUSD", timeframe: "4h" });
    expect(sockets[0]!.send).not.toHaveBeenCalled();

    sockets[0]!.onopen?.();
    expect(sent()).toEqual([{ method: "SUBSCRIBE", params: ["btcusdt@kline_4h"], id: 1 }]);

    await source.getCandles({ symbol: "BTCUSD", timeframe: "4h", toMs: 1_000 });
    await source.getCandles({ symbol: "BTCUSD", timeframe: "4h" });
    expect(sent()).toHaveLength(1);

    await source.getCandles({ symbol: "ETHUSD", timeframe: "1d" });
    expect(sent()[1]).toEqual({ method: "SUBSCRIBE", params: ["ethusdt@kline_1d"], id: 2 });
  });

  it("emits candle events from kline frames", () => {
    const { source, sockets } = setup();
    const seen: unknown[] = [];
    source.subscribe((e) => seen.push(e));
    source.connect?.();
    sockets[0]!.onopen?.();
    sockets[0]!.onmessage?.({ data: JSON.stringify({ result: null, id: 1 }) });
    sockets[0]!.onmessage?.({
      data: JSON.stringify({ stream: "btcusdt@kline_4h", data: { e: "kline", s: "BTCUSDT", k: KLINE_FRAME } }),
    });
    expect(seen).toEqual([expect.objectContaining({ type: "candle", symbol: "BTCUSD", volume: 1234.5 })]);
  });

  it("streams futures bars from a socket of their own, and reopens it", async () => {
    vi.useFakeTimers();
    try {
      const { source, sockets, sent } = setup(["XAUUSD"]);
      const seen: unknown[] = [];
      source.subscribe((e) => seen.push(e));
      source.connect?.();
      expect(sockets).toHaveLength(1);
      await source.getCandles({ symbol: "XAUUSD", timeframe: "4h" });
      expect(sockets[1]!.url).toBe("wss://fstream.binance.com/market/stream?streams=xauusdt@kline_4h");
      await source.getCandles({ symbol: "XAUUSD", timeframe: "1h" });
      sockets[1]!.onopen?.();
      expect(sent(1).at(-1)!.params).toEqual(["xauusdt@kline_4h", "xauusdt@kline_1h"]);
      sockets[1]!.onmessage?.({
        data: JSON.stringify({ data: { e: "kline", s: "XAUUSDT", k: { ...KLINE_FRAME, s: "XAUUSDT" } } }),
      });
      expect(seen).toEqual([expect.objectContaining({ type: "candle", symbol: "XAUUSD", volume: 1234.5 })]);

      sockets[1]!.onclose?.();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(sockets[2]!.url).toContain("xauusdt@kline_4h/xauusdt@kline_1h");
      source.disconnect?.();
      expect(sockets[2]!.close).toHaveBeenCalled();
      sockets[2]!.onclose?.();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(sockets).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops the oldest kline beyond the cap and re-subscribes after a reconnect", async () => {
    vi.useFakeTimers();
    try {
      const { source, sockets, sent } = setup();
      source.connect?.();
      sockets[0]!.onopen?.();
      for (const tf of ["1m", "5m", "15m", "30m", "1h"]) {
        await source.getCandles({ symbol: "BTCUSD", timeframe: tf });
      }
      expect(sent().at(-1)).toEqual({ method: "UNSUBSCRIBE", params: ["btcusdt@kline_1m"], id: 6 });

      sockets[0]!.onclose?.();
      await vi.advanceTimersByTimeAsync(1_000);
      sockets[1]!.onopen?.();
      expect(sent(1)).toEqual([
        {
          method: "SUBSCRIBE",
          params: ["btcusdt@kline_5m", "btcusdt@kline_15m", "btcusdt@kline_30m", "btcusdt@kline_1h"],
          id: 7,
        },
      ]);
      source.disconnect?.();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("gold and PAX Gold", () => {
  it("are separate symbols, each showing only its own bars", async () => {
    const LISTED = Date.UTC(2025, 11, 8);
    const urls: URL[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      urls.push(new URL(String(input)));
      return Response.json([[LISTED, "1", "2", "0.5", "1.5", "10"]]);
    }) as unknown as typeof fetch;
    const data = createBinanceMarketData({ symbols: ["XAUUSD", "PAXGUSD"], fetchImpl });

    expect((await data.getSymbols()).map((s) => [s.name, s.category])).toEqual([
      ["XAUUSD", "COMMODITIES"],
      ["PAXGUSD", "COMMODITIES"],
    ]);
    for (const symbol of ["XAUUSD", "PAXGUSD"]) {
      const candles = await data.getCandles({ symbol, timeframe: "1w", limit: 300 });
      expect(candles.map((c) => c.source)).toEqual([undefined]);
    }
    expect(urls.map((u) => [u.host, u.searchParams.get("symbol")])).toEqual([
      ["fapi.binance.com", "XAUUSDT"],
      ["api.binance.com", "PAXGUSDT"],
    ]);
  });
});

describe("findHistorySourceBoundary", () => {
  it("marks where borrowed bars end, and nothing when every bar is native", () => {
    const bars = [{ time: 1, source: "OLD" }, { time: 2 }, { time: 3 }];
    expect(findHistorySourceBoundary(bars)).toEqual({ time: 2, label: "OLD" });
    expect(findHistorySourceBoundary([{ time: 1 }, { time: 2 }])).toBeNull();
  });
});

describe("shares behind the stock perpetuals", () => {
  const DAY = 86_400;
  const MONDAY = Date.UTC(2026, 2, 23) / 1000;
  const row = (time: number, o = 10, h = 12, l = 9, c = 11, v = 5) => [time, o, h, l, c, v];
  const rows = [row(MONDAY - 3 * DAY), row(MONDAY), row(MONDAY + DAY)];
  const html = () => new Response("<!doctype html>", { headers: { "content-type": "text/html" } });

  function setup(file: () => Response) {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      // What continues the saved bars; stock-tail.test.ts covers it.
      if (url.includes("interval=30m") || url.includes("tradingSchedule")) return Response.json([]);
      calls.push(`${init?.method ?? "GET"} ${url.startsWith("/") ? url : new URL(url).host}`);
      return url.startsWith("/history/")
        ? file()
        : Response.json([[MONDAY * 1000, "20", "21", "19", "20", "1"]]);
    }) as unknown as typeof fetch;
    const data = createBinanceMarketData({ symbols: ["NVDA", "NVDA.US"], fetchImpl, historyBaseUrl: "/history" });
    return { calls, data };
  }

  it("groups days into Monday weeks", () => {
    const candle = (time: number, high: number, close: number) => ({ time, open: 10, high, low: 9, close, volume: 5 });
    // Friday, then Monday and Tuesday of the next week.
    const weeks = dailyToWeekly([
      candle(MONDAY - 3 * DAY, 12, 11),
      candle(MONDAY, 15, 13),
      candle(MONDAY + DAY, 14, 12),
    ]);
    expect(weeks).toEqual([
      { time: MONDAY - 7 * DAY, open: 10, high: 12, low: 9, close: 11, volume: 5 },
      { time: MONDAY, open: 10, high: 15, low: 9, close: 12, volume: 10 },
    ]);
  });

  it("groups hours into 4h bars counted from each session's open", () => {
    const HOUR = 3_600;
    // 09:30 in New York, before and after the clocks change on 8 March 2026.
    const winter = Date.UTC(2026, 2, 6, 14, 30) / 1000;
    const summer = Date.UTC(2026, 2, 9, 13, 30) / 1000;
    const session = (open: number) =>
      Array.from({ length: 7 }, (_, i) => ({
        time: open + i * HOUR, open: i, high: 10 + i, low: -i, close: i + 1, volume: 1,
      }));
    const bars = hourlyToFourHour([...session(winter), ...session(summer)]);
    expect(bars.map((b) => [b.time, b.volume])).toEqual([
      [winter, 4], [winter + 4 * HOUR, 3], [summer, 4], [summer + 4 * HOUR, 3],
    ]);
    expect(bars[1]).toEqual({ time: winter + 4 * HOUR, open: 4, high: 16, low: -6, close: 7, volume: 3 });
  });

  it("read 1h and 4h from the hourly file", async () => {
    const { calls, data } = setup(() => Response.json([row(MONDAY + 48_600), row(MONDAY + 52_200)]));
    expect(await data.getCandles({ symbol: "NVDA.US", timeframe: "1h" })).toHaveLength(2);
    expect(await data.getCandles({ symbol: "NVDA.US", timeframe: "4h" })).toHaveLength(1);
    expect(calls).toEqual(["GET /history/NVDA_1h.json"]);
  });

  it("are a separate symbol: neither chart mixes in the other's bars", async () => {
    const { calls, data } = setup(() => Response.json(rows));
    const perpetual = await data.getCandles({ symbol: "NVDA", timeframe: "1d", limit: 300 });
    expect(perpetual.map((c) => [c.time, c.source])).toEqual([[MONDAY, undefined]]);
    const shares = await data.getCandles({ symbol: "NVDA.US", timeframe: "1d", limit: 300 });
    expect(shares.map((c) => [c.time, c.source])).toEqual(rows.map(([time]) => [time, undefined]));
    expect(calls).toEqual(["GET fapi.binance.com", "GET /history/NVDA.json"]);
  });

  it("honours the requested window and limit from one download", async () => {
    const { calls, data } = setup(() => Response.json(rows));
    const times = async (request: { limit?: number; fromMs?: number; toMs?: number }) =>
      (await data.getCandles({ symbol: "NVDA.US", timeframe: "1d", ...request })).map((c) => c.time);
    expect(await times({ limit: 1 })).toEqual([MONDAY + DAY]);
    // `toMs` is exclusive.
    expect(await times({ fromMs: 0, toMs: MONDAY * 1000 })).toEqual([MONDAY - 3 * DAY]);
    expect(calls).toHaveLength(1);
  });

  it("have nothing below 1h and no quote", async () => {
    const { calls, data } = setup(() => Response.json(rows));
    expect(await data.getCandles({ symbol: "NVDA.US", timeframe: "15m", limit: 300 })).toEqual([]);
    expect(await data.getQuote!("NVDA.US")).toBeNull();
    expect(calls).toEqual([]);
  });

  it("are listed only when their file was downloaded", async () => {
    const names = async (file: () => Response) =>
      (await setup(file).data.getSymbols()).map((s) => [s.name, s.category]);
    expect(await names(() => Response.json(rows))).toEqual([["NVDA", "STOCKS"], ["NVDA.US", "STOCKS"]]);
    for (const missing of [html, () => new Response("", { status: 404 })]) {
      expect(await names(missing)).toEqual([["NVDA", "STOCKS"]]);
    }
  });

  it("reject when the file fails, and try again on the next request", async () => {
    let status = 500;
    const { data } = setup(() => (status === 200 ? Response.json(rows) : new Response("", { status })));
    const request = { symbol: "NVDA.US", timeframe: "1w" };
    await expect(data.getCandles(request)).rejects.toThrow("500");
    status = 200;
    expect(await data.getCandles(request)).toHaveLength(2);
  });
});
