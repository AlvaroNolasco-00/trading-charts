import { describe, expect, it, vi } from "vitest";
import { findHistorySourceBoundary } from "../lib/chart-plugins/history-source/history-source";
import {
  buildKlineUrl,
  buildStreamUrl,
  createBinanceMarketData,
  dailyToWeekly,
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
      "wss://fstream.binance.com/stream?streams=xauusdt@bookTicker",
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
      "wss://fstream.binance.com/stream?streams=xauusdt@bookTicker",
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

  function setup() {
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
      symbols: ["BTCUSD", "ETHUSD"],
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

describe("gold history from before the perpetual was listed", () => {
  const WEEK = 7 * 86_400_000;
  const LISTED = Date.UTC(2025, 11, 8);
  const bar = (t: number): BinanceKline => [t, "1", "2", "0.5", "1.5", "10"];
  const json = (rows: unknown, status = 200) => new Response(JSON.stringify(rows), { status });

  function setup(older: () => Response, native: BinanceKline[] = [bar(LISTED), bar(LISTED + WEEK)]) {
    const urls: URL[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      urls.push(url);
      return url.searchParams.get("symbol") === "PAXGUSDT" ? older() : json(native);
    }) as unknown as typeof fetch;
    return { urls, data: createBinanceMarketData({ symbols: ["XAUUSD", "ANT"], fetchImpl }) };
  }

  it("prepends labelled PAXG spot bars that end before the first native bar", async () => {
    const { urls, data } = setup(() => json([bar(LISTED - 2 * WEEK), bar(LISTED - WEEK)]));
    const candles = await data.getCandles({ symbol: "XAUUSD", timeframe: "1w", limit: 300 });

    expect(candles.map((c) => c.source)).toEqual(["PAXG", "PAXG", undefined, undefined]);
    expect(candles.map((c) => c.time)).toEqual([...candles.map((c) => c.time)].sort((a, b) => a - b));
    expect(urls[1]!.host).toBe("api.binance.com");
    expect(urls[1]!.searchParams.get("limit")).toBe("298");
    expect(urls[1]!.searchParams.get("endTime")).toBe(String(LISTED - 1));
    expect(findHistorySourceBoundary(candles)).toEqual({ time: LISTED / 1000, label: "PAXG" });
  });

  it("serves a scroll-back page that predates the listing", async () => {
    const { urls, data } = setup(() => json([bar(LISTED - 5 * WEEK)]), []);
    const request = { symbol: "XAUUSD", timeframe: "1w", fromMs: LISTED - 9 * WEEK, toMs: LISTED - 4 * WEEK };
    expect(await data.getCandles(request)).toHaveLength(1);
    expect(urls[1]!.searchParams.get("startTime")).toBe(String(request.fromMs));
    expect(urls[1]!.searchParams.get("endTime")).toBe(String(request.toMs - 1));
  });

  it("borrows nothing for short intervals, other symbols or a full page", async () => {
    const { urls, data } = setup(() => json([]));
    await data.getCandles({ symbol: "XAUUSD", timeframe: "1h", limit: 300 });
    await data.getCandles({ symbol: "ANT", timeframe: "1w", limit: 300 });
    await data.getCandles({ symbol: "XAUUSD", timeframe: "1w", limit: 2 });
    expect(urls.map((u) => u.searchParams.get("symbol"))).not.toContain("PAXGUSDT");
  });

  it("keeps the native bars when PAXG fails, but rejects when there are none", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const request = { symbol: "XAUUSD", timeframe: "1w", toMs: LISTED };
    expect(await setup(() => json({}, 500)).data.getCandles(request)).toHaveLength(2);
    await expect(setup(() => json({}, 500), []).data.getCandles(request)).rejects.toThrow("500");
    warn.mockRestore();
  });

  it("finds no boundary when every bar is native", () => {
    expect(findHistorySourceBoundary([{ time: 1 }, { time: 2 }])).toBeNull();
  });
});

describe("stock history from before the perpetual was listed", () => {
  const DAY = 86_400;
  const LISTED = Date.UTC(2026, 2, 23) / 1000; // a Monday
  const row = (time: number, o = 10, h = 12, l = 9, c = 11, v = 5) => [time, o, h, l, c, v];
  const native: BinanceKline[] = [[LISTED * 1000, "20", "21", "19", "20", "1"]];

  function setup(file: () => Response) {
    const files: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (!url.startsWith("/history/")) {
        // Nothing traded before the listing.
        const end = new URL(url).searchParams.get("endTime");
        return Response.json(end && Number(end) < LISTED * 1000 ? [] : native);
      }
      files.push(url);
      return file();
    }) as unknown as typeof fetch;
    return { files, data: createBinanceMarketData({ symbols: ["NVDA"], fetchImpl, historyBaseUrl: "/history" }) };
  }

  it("groups days into Monday weeks", () => {
    const candle = (time: number, high: number, close: number) => ({ time, open: 10, high, low: 9, close, volume: 5 });
    // Friday, then Monday and Tuesday of the next week.
    const weeks = dailyToWeekly([
      candle(LISTED - 3 * DAY, 12, 11),
      candle(LISTED, 15, 13),
      candle(LISTED + DAY, 14, 12),
    ]);
    expect(weeks).toEqual([
      { time: LISTED - 7 * DAY, open: 10, high: 12, low: 9, close: 11, volume: 5 },
      { time: LISTED, open: 10, high: 15, low: 9, close: 12, volume: 10 },
    ]);
  });

  it("prepends saved bars, never overlapping native ones, and pages back from one download", async () => {
    const rows = [row(LISTED - 3 * DAY), row(LISTED - 2 * DAY), row(LISTED - DAY), row(LISTED), row(LISTED + DAY)];
    const { files, data } = setup(() => Response.json(rows));
    const candles = await data.getCandles({ symbol: "NVDA", timeframe: "1d", limit: 3 });
    expect(candles.map((c) => [c.time, c.source])).toEqual([
      [LISTED - 2 * DAY, "NVDA stock"],
      [LISTED - DAY, "NVDA stock"],
      [LISTED, undefined],
    ]);
    const page = await data.getCandles({
      symbol: "NVDA", timeframe: "1d", fromMs: 0, toMs: (LISTED - 2 * DAY) * 1000,
    });
    expect(page.map((c) => c.time)).toEqual([LISTED - 3 * DAY]);
    expect(files).toEqual(["/history/NVDA.json"]);
  });

  it("shows only native bars when the file was never downloaded", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const html = () => new Response("<!doctype html>", { headers: { "content-type": "text/html" } });
    for (const missing of [html, () => new Response("", { status: 404 })]) {
      const { data } = setup(missing);
      expect(await data.getCandles({ symbol: "NVDA", timeframe: "1w", limit: 300 })).toHaveLength(1);
    }
    info.mockRestore();
  });
});
