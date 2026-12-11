import { describe, expect, it, vi } from "vitest";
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
