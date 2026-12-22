import type {
  CandleRequest,
  ConnectionState,
  HistoryKey,
  MarketDataSource,
  MarketEvent,
  OpenChartsAdapter,
  Quote,
  Unsubscribe,
} from "../../src/adapter/types.ts";
import { safeStorage } from "../../src/lib/safe-storage.ts";
import type { Candle, Symbol } from "../../src/services/schemas.ts";
import {
  ALPHA_VANTAGE_SIGNUP_URL,
  alphaVantageUrl,
  parseAlphaVantageWeekly,
  type AlphaVantageWeek,
} from "./alpha-vantage.ts";

/**
 * A live market-data adapter for Binance's public API.
 *
 * This exists to show that the OpenCharts adapter contract is implementable
 * against a real backend, in one file, with no changes to the terminal. It
 * needs no API key: klines and book tickers are public endpoints.
 *
 * Market data is live. Trading is whatever you compose with it — see
 * `createBinancePaperAdapter()` below, which pairs this feed with the bundled
 * paper-trading engine so you can trade live prices without risking anything.
 *
 * Caveats worth knowing before you ship this:
 *   - Binance restricts access from some jurisdictions, and rate-limits by IP.
 *   - Ticks are best bid/ask (`@bookTicker`), not trades. The charted bar's
 *     traded OHLC and volume come from a `@kline_<interval>` stream, subscribed
 *     on the same socket when its candles are requested (spot and futures;
 *     Alpha is REST-polled and has no live bar).
 *   - Symbols are hardcoded below; a production adapter would read
 *     `/api/v3/exchangeInfo` and derive tick sizes from the filters.
 */

type BinanceMarket = "spot" | "futures" | "alpha";

/**
 * Spot and USDⓈ-M futures live on different hosts. Gold and the US index ETFs
 * are only listed as TradFi perpetuals on futures. Ondo tokenized stocks are
 * only listed on Binance Alpha, which is polled over REST, so it has no `ws`.
 */
const ENDPOINTS: Record<BinanceMarket, { rest: string; ws: string }> = {
  spot: { rest: "https://api.binance.com/api/v3", ws: "wss://stream.binance.com:9443/stream" },
  futures: { rest: "https://fapi.binance.com/fapi/v1", ws: "wss://fstream.binance.com/stream" },
  alpha: { rest: "https://www.binance.com/bapi/defi/v1/public/alpha-trade", ws: "" },
};

/** How often Alpha quotes are refreshed. */
const ALPHA_POLL_MS = 3_000;

/** Display name → Binance pair. USD here means USDT on Binance. Spot unless `market` says otherwise. */
const SYMBOL_MAP: Record<
  string,
  {
    pair: string;
    label: string;
    tickSize: number;
    market?: BinanceMarket;
    category?: string;
    /**
     * Where bars from before `pair` was listed come from: a spot pair, or the
     * daily file that `pnpm run fetch:history` saves for this symbol.
     */
    olderHistory?: { label: string } & ({ pair: string } | { file: true });
  }
> = {
  BTCUSD: { pair: "BTCUSDT", label: "Bitcoin", tickSize: 0.01 },
  ETHUSD: { pair: "ETHUSDT", label: "Ethereum", tickSize: 0.01 },
  SOLUSD: { pair: "SOLUSDT", label: "Solana", tickSize: 0.01 },
  BNBUSD: { pair: "BNBUSDT", label: "BNB", tickSize: 0.01 },
  XRPUSD: { pair: "XRPUSDT", label: "XRP", tickSize: 0.0001 },
  ADAUSD: { pair: "ADAUSDT", label: "Cardano", tickSize: 0.0001 },
  AVAXUSD: { pair: "AVAXUSDT", label: "Avalanche", tickSize: 0.001 },
  DOTUSD: { pair: "DOTUSDT", label: "Polkadot", tickSize: 0.001 },
  LTCUSD: { pair: "LTCUSDT", label: "Litecoin", tickSize: 0.01 },
  QNTUSD: { pair: "QNTUSDT", label: "Quant", tickSize: 0.01 },
  XAUUSD: {
    pair: "XAUUSDT",
    label: "Gold",
    tickSize: 0.01,
    market: "futures",
    category: "COMMODITIES",
    // The perpetual was listed in December 2025; PAX Gold (one token, one troy
    // ounce) has traded on spot since August 2020.
    olderHistory: { pair: "PAXGUSDT", label: "PAXG" },
  },
  SPY: {
    pair: "SPYUSDT",
    label: "S&P 500 ETF",
    tickSize: 0.01,
    market: "futures",
    category: "INDICES",
    olderHistory: { file: true, label: "SPY ETF" },
  },
  QQQ: {
    pair: "QQQUSDT",
    label: "Nasdaq-100 ETF",
    tickSize: 0.01,
    market: "futures",
    category: "INDICES",
    olderHistory: { file: true, label: "QQQ ETF" },
  },
  NVDA: {
    pair: "NVDAUSDT",
    label: "NVIDIA",
    tickSize: 0.01,
    market: "futures",
    category: "STOCKS",
    olderHistory: { file: true, label: "NVDA stock" },
  },
  GOOGL: {
    pair: "GOOGLUSDT",
    label: "Alphabet (Google)",
    tickSize: 0.01,
    market: "futures",
    category: "STOCKS",
    olderHistory: { file: true, label: "GOOGL stock" },
  },
  EBAY: {
    pair: "EBAYUSDT",
    label: "eBay",
    tickSize: 0.01,
    market: "futures",
    category: "STOCKS",
    olderHistory: { file: true, label: "EBAY stock" },
  },
  MELI: {
    pair: "MELIUSDT",
    label: "MercadoLibre",
    tickSize: 0.01,
    market: "futures",
    category: "STOCKS",
    olderHistory: { file: true, label: "MELI stock" },
  },
  // Went public on 19 November 2026, so there is no older history to borrow.
  ANT: { pair: "ANTUSDT", label: "Anthropic", tickSize: 0.01, market: "futures", category: "STOCKS" },
  // Alpha names markets by token id: ALPHA_692 is NVDAon (Ondo tokenized NVIDIA).
  NVDAONUSD: { pair: "ALPHA_692USDT", label: "NVIDIA (Ondo)", tickSize: 0.01, market: "alpha", category: "STOCKS" },
};

function marketOf(symbol: string): BinanceMarket {
  return SYMBOL_MAP[symbol]?.market ?? "spot";
}

const PAIR_TO_SYMBOL = new Map(
  Object.entries(SYMBOL_MAP).map(([symbol, { pair }]) => [pair, symbol]),
);

/** OpenCharts timeframes happen to match Binance's interval strings. */
const INTERVALS = new Set(["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w"]);

// ── Pure helpers (exported for tests) ─────────────────────

export function toBinancePair(symbol: string): string | null {
  return SYMBOL_MAP[symbol]?.pair ?? null;
}

export function fromBinancePair(pair: string): string | null {
  return PAIR_TO_SYMBOL.get(pair.toUpperCase()) ?? null;
}

export type BinanceKline = [
  openTime: number | string,
  open: string,
  high: string,
  low: string,
  close: string,
  volume: string,
  ...rest: unknown[],
];

/**
 * Binance sends prices as strings and times in milliseconds; OpenCharts wants
 * numbers and seconds.
 */
export function klineToCandle(kline: BinanceKline): Candle {
  return {
    time: Math.floor(Number(kline[0]) / 1000),
    open: Number(kline[1]),
    high: Number(kline[2]),
    low: Number(kline[3]),
    close: Number(kline[4]),
    volume: Number(kline[5]),
  };
}

export function buildKlineUrl(request: CandleRequest): string | null {
  const pair = toBinancePair(request.symbol);
  if (!pair || !INTERVALS.has(request.timeframe)) return null;

  const params = new URLSearchParams({ symbol: pair, interval: request.timeframe });
  // Binance caps at 1000 bars per call.
  params.set("limit", String(Math.min(1000, Math.max(1, Math.floor(request.limit ?? 500)))));
  if (request.fromMs != null) params.set("startTime", String(Math.floor(request.fromMs)));
  // `toMs` is exclusive in the OpenCharts contract but Binance's `endTime` is
  // inclusive, so the boundary bar would come back twice while the chart pages
  // backwards. Step back a millisecond.
  if (request.toMs != null) params.set("endTime", String(Math.floor(request.toMs) - 1));
  return `${ENDPOINTS[marketOf(request.symbol)].rest}/klines?${params.toString()}`;
}

/**
 * Only on these intervals is older history borrowed: the small price difference
 * between the two instruments is noise on a daily bar but not on a short one.
 */
const OLDER_HISTORY_INTERVALS = new Set(["1d", "1w"]);

/**
 * The request for the borrowed bars that precede `native`, or null when there
 * is nothing to borrow. Native bars always win: the range ends before the first.
 */
export function olderHistoryRequest(
  request: CandleRequest,
  native: readonly Candle[],
): (CandleRequest & { limit: number; toMs: number }) | null {
  if (!SYMBOL_MAP[request.symbol]?.olderHistory) return null;
  if (!OLDER_HISTORY_INTERVALS.has(request.timeframe)) return null;

  const wanted = Math.min(1000, Math.max(1, Math.floor(request.limit ?? 500))) - native.length;
  if (wanted <= 0) return null;
  const endMs = native[0] ? native[0].time * 1000 : request.toMs;
  if (endMs == null || (request.fromMs != null && endMs <= request.fromMs)) return null;
  return { ...request, limit: wanted, toMs: endMs };
}

function spotKlineUrl(pair: string, request: CandleRequest & { limit: number; toMs: number }): string {
  const params = new URLSearchParams({
    symbol: pair,
    interval: request.timeframe,
    limit: String(request.limit),
    endTime: String(Math.floor(request.toMs) - 1),
  });
  if (request.fromMs != null) params.set("startTime", String(Math.floor(request.fromMs)));
  return `${ENDPOINTS.spot.rest}/klines?${params.toString()}`;
}

/** One day in a `public/history` file: time (s, 00:00 UTC), OHLC, volume. */
export type DailyRow = [number, number, number, number, number, number];

const DAY_S = 86_400;

/** Group daily bars into weeks that open on Monday 00:00 UTC, as Binance's do. */
export function dailyToWeekly(days: readonly Candle[]): Candle[] {
  const weeks: Candle[] = [];
  for (const day of days) {
    // 1970-01-01 was a Thursday, three days after a Monday.
    const dayIndex = Math.floor(day.time / DAY_S);
    const time = (dayIndex - ((dayIndex + 3) % 7)) * DAY_S;
    const week = weeks.at(-1);
    if (week?.time !== time) {
      weeks.push({ ...day, time });
      continue;
    }
    week.high = Math.max(week.high, day.high);
    week.low = Math.min(week.low, day.low);
    week.close = day.close;
    week.volume += day.volume;
  }
  return weeks;
}

/** At most this many kline streams per socket: the charts on screen, plus a little history. */
const MAX_KLINE_STREAMS = 4;

/** Stream name for one pair's bars on one interval, e.g. `btcusdt@kline_4h`. */
export function klineStreamName(pair: string, interval: string): string {
  return `${pair.toLowerCase()}@kline_${interval}`;
}

/** The `k` object of a kline stream frame (only the fields used here). */
export interface BinanceKlineFrame {
  /** Bar open time, ms. */
  t: number;
  s: string;
  i: string;
  o: string;
  h: string;
  l: string;
  c: string;
  v: string;
}

/** A kline frame as an OpenCharts candle event; null for an unknown pair or bad numbers. */
export function klineFrameToEvent(k: BinanceKlineFrame): MarketEvent | null {
  const symbol = fromBinancePair(k.s);
  if (!symbol) return null;
  const event: MarketEvent = {
    type: "candle",
    symbol,
    timeframe: k.i,
    open: Number(k.o),
    high: Number(k.h),
    low: Number(k.l),
    close: Number(k.c),
    volume: Number(k.v),
    timestamp: Math.floor(Number(k.t) / 1000),
  };
  const nums = [event.open, event.high, event.low, event.close, event.volume, event.timestamp];
  return nums.every(Number.isFinite) ? event : null;
}

/** Combined book-ticker stream for the symbols that trade on `market`. */
export function buildStreamUrl(symbols: readonly string[], market: BinanceMarket = "spot"): string {
  const streams = symbols
    .filter((s) => marketOf(s) === market)
    .map((s) => toBinancePair(s))
    .filter((pair): pair is string => pair !== null)
    .map((pair) => `${pair.toLowerCase()}@bookTicker`)
    .join("/");
  return `${ENDPOINTS[market].ws}?streams=${streams}`;
}

function symbolSpec(name: string): Symbol {
  const { tickSize, label, category = "CRYPTO" } = SYMBOL_MAP[name]!;
  return {
    id: name,
    name,
    displayName: label,
    category,
    contractSize: 1,
    tickSize,
    tickValue: tickSize,
    marginPercent: 1,
    maxLeverage: 100,
    commission: 0,
    swapLong: 0,
    swapShort: 0,
    tradingHoursStart: null,
    tradingHoursEnd: null,
    isActive: true,
  } as Symbol;
}

export const HISTORY_KEY_STORAGE = "oc-alphavantage-key";
/** Older history only changes when a stock splits, and the free quota is small. */
const REMOTE_HISTORY_TTL_MS = 7 * 86_400_000;

/**
 * Weekly stock history fetched with the visitor's own key, for hosts without the
 * downloaded files. Kept in storage so each symbol costs one request a week.
 */
function createRemoteHistory(names: string[], doFetch: typeof fetch) {
  const pending = new Map<string, Promise<Candle[]>>();
  const cacheKey = (symbol: string) => `oc-history-${symbol}`;
  const savedKey = () => safeStorage.getItem(HISTORY_KEY_STORAGE) ?? "";

  const download = async (symbol: string, key: string): Promise<Candle[]> => {
    const response = await doFetch(alphaVantageUrl(symbol, key), { signal: AbortSignal.timeout(15_000) });
    const body = response.ok
      ? ((await response.json()) as { "Weekly Adjusted Time Series"?: Record<string, AlphaVantageWeek> })
      : {};
    const series = body["Weekly Adjusted Time Series"];
    // Their own message is not passed on: it can quote the key.
    if (!series) throw new Error("Alpha Vantage sent no history: check the key, or the daily limit is used up.");
    const candles = dailyToWeekly(parseAlphaVantageWeekly(series));
    safeStorage.setJSON(cacheKey(symbol), { at: Date.now(), candles });
    return candles;
  };

  const load = (symbol: string): Promise<Candle[]> => {
    const cached = safeStorage.getJSON<{ at: number; candles: Candle[] } | null>(cacheKey(symbol), null);
    if (cached && Date.now() - cached.at < REMOTE_HISTORY_TTL_MS) return Promise.resolve(cached.candles);
    const key = savedKey();
    if (!key) return Promise.resolve(cached?.candles ?? []);
    let request = pending.get(symbol);
    if (!request) {
      request = download(symbol, key).finally(() => pending.delete(symbol));
      pending.set(symbol, request);
    }
    return request;
  };

  /** Null when no listed symbol has stock history, so there is nothing to unlock. */
  const probe = names.find((name) => {
    const older = SYMBOL_MAP[name]?.olderHistory;
    return older !== undefined && "file" in older;
  });
  const historyKey: HistoryKey | undefined = probe
    ? {
        provider: "Alpha Vantage",
        signupUrl: ALPHA_VANTAGE_SIGNUP_URL,
        isSet: () => Promise.resolve(savedKey() !== ""),
        set: async (value) => {
          const key = value.trim();
          if (!key) {
            safeStorage.removeItem(HISTORY_KEY_STORAGE);
            return;
          }
          await download(probe, key);
          if (!safeStorage.setItem(HISTORY_KEY_STORAGE, key)) {
            throw new Error("This browser would not save the key.");
          }
        },
      }
    : undefined;

  return { load, historyKey };
}

export interface BinanceOptions {
  /** Restrict to a subset of the symbols above. */
  symbols?: string[];
  /** Folder with the files from `pnpm run fetch:history`; defaults to the app's own. */
  historyBaseUrl?: string;
  /** Injected in tests; defaults to the global fetch. */
  fetchImpl?: typeof fetch;
  /** Injected in tests; defaults to the global WebSocket. */
  webSocketImpl?: typeof WebSocket;
}

export function createBinanceMarketData(options: BinanceOptions = {}): MarketDataSource {
  const names = options.symbols?.filter((s) => s in SYMBOL_MAP) ?? Object.keys(SYMBOL_MAP);
  const doFetch = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const SocketImpl = options.webSocketImpl ?? globalThis.WebSocket;

  const historyBaseUrl = options.historyBaseUrl ?? `${import.meta.env.BASE_URL}history`;

  const remoteHistory = createRemoteHistory(names, doFetch);

  const createFeed = (market: BinanceMarket, marketNames: string[]) =>
    market === "alpha"
      ? createAlphaFeed(marketNames, doFetch)
      : createMarketFeed(marketNames, market, doFetch, SocketImpl, historyBaseUrl, remoteHistory.load);

  const markets = [...new Set(names.map(marketOf))];
  // One market only: a single feed, no merging needed.
  if (markets.length <= 1) {
    return { ...createFeed(markets[0] ?? "spot", names), historyKey: remoteHistory.historyKey };
  }

  const feeds = new Map(
    markets.map((market) => [market, createFeed(market, names.filter((s) => marketOf(s) === market))]),
  );
  const all = [...feeds.values()];

  // The feeds read as one connection: live only when all of them are.
  const combinedState = (): ConnectionState => {
    const states = all.map((f) => f.getConnectionState?.() ?? "disconnected");
    if (states.every((s) => s === "connected")) return "connected";
    if (states.includes("reconnecting")) return "reconnecting";
    if (states.includes("connecting")) return "connecting";
    if (states.includes("connected")) return "reconnecting";
    return "disconnected";
  };
  const stateListeners = new Set<(state: ConnectionState) => void>();
  let state = combinedState();
  const onFeedState = () => {
    const next = combinedState();
    if (next === state) return;
    state = next;
    for (const listener of [...stateListeners]) {
      try {
        listener(next);
      } catch (err) {
        console.error("[binance] connection listener threw", err);
      }
    }
  };
  for (const feed of all) feed.onConnectionChange?.(onFeedState);

  return {
    historyKey: remoteHistory.historyKey,
    getSymbols: () => Promise.resolve(names.map(symbolSpec)),
    getCandles: (request) =>
      feeds.get(marketOf(request.symbol))?.getCandles(request) ?? Promise.resolve([]),
    getQuote: (symbol) => feeds.get(marketOf(symbol))?.getQuote?.(symbol) ?? Promise.resolve(null),
    subscribe: (handler) => {
      const unsubscribes = all.map((f) => f.subscribe(handler));
      return () => {
        for (const unsubscribe of unsubscribes) unsubscribe();
      };
    },
    connect: () => {
      for (const feed of all) feed.connect?.();
    },
    disconnect: () => {
      for (const feed of all) feed.disconnect?.();
    },
    getConnectionState: () => state,
    onConnectionChange: (listener) => {
      stateListeners.add(listener);
      listener(state);
      return () => {
        stateListeners.delete(listener);
      };
    },
  };
}

/**
 * Binance Alpha. Its books are thin and its ticker stream can stay silent for
 * long stretches, so best bid/ask is polled from the order book instead.
 */
function createAlphaFeed(names: string[], doFetch: typeof fetch): MarketDataSource {
  const handlers = new Set<(event: MarketEvent) => void>();
  const stateListeners = new Set<(state: ConnectionState) => void>();
  let state: ConnectionState = "disconnected";
  let timer: ReturnType<typeof setTimeout> | null = null;
  // Bumped on connect/disconnect so a poll still in flight is discarded.
  let generation = 0;
  let running = false;

  const notify = <T>(listeners: Set<(value: T) => void>, value: T) => {
    for (const listener of [...listeners]) {
      try {
        listener(value);
      } catch (err) {
        console.error("[binance] listener threw", err);
      }
    }
  };

  const setState = (next: ConnectionState) => {
    if (state === next) return;
    state = next;
    notify(stateListeners, next);
  };

  /** Alpha wraps every payload as `{ code, data }`. */
  const getData = async <T>(url: string): Promise<T> => {
    const response = await doFetch(url);
    if (!response.ok) {
      throw new Error(`Binance Alpha failed: ${response.status} ${response.statusText}`);
    }
    const body = (await response.json()) as { code?: string; data?: T };
    if (body.code !== "000000" || body.data == null) {
      throw new Error(`Binance Alpha failed: code ${body.code}`);
    }
    return body.data;
  };

  const getQuote = async (symbol: string): Promise<Quote | null> => {
    const pair = toBinancePair(symbol);
    if (!pair) return null;
    const book = await getData<{ bids?: [string, string][]; asks?: [string, string][] }>(
      `${ENDPOINTS.alpha.rest}/fullDepth?symbol=${pair}&limit=5`,
    );
    const bid = book.bids?.[0]?.[0];
    const ask = book.asks?.[0]?.[0];
    if (bid == null || ask == null) return null;
    return { symbol, bid: Number(bid), ask: Number(ask), timestamp: Date.now() };
  };

  const poll = async (current: number) => {
    const results = await Promise.allSettled(names.map(getQuote));
    if (current !== generation) return;
    for (const result of results) {
      if (result.status === "fulfilled" && result.value) {
        notify<MarketEvent>(handlers, { type: "tick", ...result.value });
      }
    }
    setState(results.some((r) => r.status === "fulfilled") ? "connected" : "reconnecting");
    timer = setTimeout(() => void poll(current), ALPHA_POLL_MS);
  };

  return {
    getSymbols: () => Promise.resolve(names.map(symbolSpec)),

    getCandles: async (request: CandleRequest): Promise<Candle[]> => {
      const url = buildKlineUrl(request);
      if (!url) return [];
      const rows = await getData<BinanceKline[]>(url);
      if (!Array.isArray(rows)) return [];
      return rows.map(klineToCandle).filter((c) => Number.isFinite(c.close));
    },

    getQuote: (symbol) => getQuote(symbol).catch(() => null),

    subscribe: (handler: (event: MarketEvent) => void): Unsubscribe => {
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },

    connect: () => {
      if (running || names.length === 0) return;
      running = true;
      setState("connecting");
      void poll(++generation);
    },

    disconnect: () => {
      running = false;
      generation += 1;
      if (timer) clearTimeout(timer);
      timer = null;
      setState("disconnected");
    },

    getConnectionState: () => state,

    onConnectionChange: (listener) => {
      stateListeners.add(listener);
      listener(state);
      return () => {
        stateListeners.delete(listener);
      };
    },
  };
}

/** Live data for the symbols of one Binance market (spot or futures), over one socket. */
function createMarketFeed(
  names: string[],
  market: BinanceMarket,
  doFetch: typeof fetch,
  SocketImpl: typeof WebSocket,
  historyBaseUrl: string,
  loadRemoteWeekly: (symbol: string) => Promise<Candle[]>,
): MarketDataSource {

  const handlers = new Set<(event: MarketEvent) => void>();
  const stateListeners = new Set<(state: ConnectionState) => void>();
  let socket: WebSocket | null = null;
  let socketOpen = false;
  let state: ConnectionState = "disconnected";
  let reconnectAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let closedByUs = false;

  /**
   * Kline streams for the charted (pair, interval)s, oldest first. Book
   * tickers move the price, but only a kline carries the forming bar's traded
   * volume and true high/low. Capped so hopping between timeframes does not
   * pile up subscriptions; the oldest is dropped first.
   */
  const klineStreams: string[] = [];
  let requestId = 0;

  const send = (method: "SUBSCRIBE" | "UNSUBSCRIBE", params: string[]) => {
    if (!socket || !socketOpen || params.length === 0) return;
    try {
      socket.send(JSON.stringify({ method, params, id: ++requestId }));
    } catch {
      // The socket is closing; onopen re-subscribes after the reconnect.
    }
  };

  const trackKline = (request: CandleRequest) => {
    // Scroll-back pages (toMs set) are history, not the bar that is forming.
    if (request.toMs != null || !INTERVALS.has(request.timeframe)) return;
    const pair = toBinancePair(request.symbol);
    if (!pair || marketOf(request.symbol) !== market) return;
    const stream = klineStreamName(pair, request.timeframe);
    const at = klineStreams.indexOf(stream);
    if (at !== -1) {
      klineStreams.splice(at, 1);
      klineStreams.push(stream);
      return;
    }
    klineStreams.push(stream);
    send("SUBSCRIBE", [stream]);
    if (klineStreams.length > MAX_KLINE_STREAMS) send("UNSUBSCRIBE", [klineStreams.shift()!]);
  };

  const setState = (next: ConnectionState) => {
    if (state === next) return;
    state = next;
    for (const listener of [...stateListeners]) {
      try {
        listener(next);
      } catch (err) {
        console.error("[binance] connection listener threw", err);
      }
    }
  };

  const emit = (event: MarketEvent) => {
    for (const handler of [...handlers]) {
      try {
        handler(event);
      } catch (err) {
        console.error("[binance] subscriber threw", err);
      }
    }
  };

  const open = () => {
    if (socket || names.length === 0) return;
    closedByUs = false;
    setState(reconnectAttempt === 0 ? "connecting" : "reconnecting");

    socket = new SocketImpl(buildStreamUrl(names, market));

    socket.onopen = () => {
      reconnectAttempt = 0;
      socketOpen = true;
      setState("connected");
      // Also restores the charted klines after a reconnect.
      send("SUBSCRIBE", [...klineStreams]);
    };

    socket.onmessage = (message: MessageEvent) => {
      try {
        const payload = JSON.parse(String(message.data)) as {
          data?: { e?: string; s?: string; b?: string; a?: string; k?: BinanceKlineFrame };
        };
        const data = payload.data;
        if (data?.e === "kline" && data.k) {
          const event = klineFrameToEvent(data.k);
          if (event) emit(event);
          return;
        }
        if (!data?.s || data.b == null || data.a == null) return;
        const symbol = fromBinancePair(data.s);
        if (!symbol) return;
        emit({
          type: "tick",
          symbol,
          bid: Number(data.b),
          ask: Number(data.a),
          timestamp: Date.now(),
        });
      } catch {
        // A malformed frame is not worth tearing the stream down for.
      }
    };

    socket.onclose = () => {
      socket = null;
      socketOpen = false;
      if (closedByUs) {
        setState("disconnected");
        return;
      }
      // Exponential backoff, capped — Binance drops idle sockets every 24h and
      // rate-limits reconnect storms.
      setState("reconnecting");
      const delay = Math.min(30_000, 1_000 * 2 ** reconnectAttempt);
      reconnectAttempt += 1;
      reconnectTimer = setTimeout(open, delay);
    };

    socket.onerror = () => {
      // `onclose` always follows, which is where reconnection is handled.
    };
  };

  const fetchKlines = async (url: string): Promise<Candle[]> => {
    const response = await doFetch(url);
    if (!response.ok) {
      throw new Error(`Binance klines failed: ${response.status} ${response.statusText}`);
    }
    const rows = (await response.json()) as BinanceKline[];
    if (!Array.isArray(rows)) return [];
    return rows.map(klineToCandle).filter((c) => Number.isFinite(c.close));
  };

  const historyFiles = new Map<string, Promise<Candle[]>>();

  /** A symbol's saved daily bars; empty when the file was never downloaded. */
  const loadHistoryFile = (symbol: string): Promise<Candle[]> => {
    const cached = historyFiles.get(symbol);
    if (cached) return cached;
    const load = (async () => {
      const response = await doFetch(`${historyBaseUrl}/${symbol}.json`);
      // A dev server answers a missing file with index.html and a 200.
      const isJson = response.headers.get("content-type")?.includes("json");
      if (response.status === 404 || (response.ok && !isJson)) {
        console.info(`[binance] no history file for ${symbol}; see \`pnpm run fetch:history\``);
        return [];
      }
      if (!response.ok) throw new Error(`History file failed: ${response.status}`);
      const rows = (await response.json()) as DailyRow[];
      return rows.map(([time, open, high, low, close, volume]) => ({ time, open, high, low, close, volume }));
    })();
    historyFiles.set(symbol, load);
    // A failure is not remembered, so the next request tries again.
    load.catch(() => historyFiles.delete(symbol));
    return load;
  };

  const fetchOlder = async (request: CandleRequest & { limit: number; toMs: number }): Promise<Candle[]> => {
    const older = SYMBOL_MAP[request.symbol]?.olderHistory;
    if (!older) return [];
    if ("pair" in older) return fetchKlines(spotKlineUrl(older.pair, request));
    const days = await loadHistoryFile(request.symbol);
    let bars = request.timeframe === "1w" ? dailyToWeekly(days) : days;
    if (days.length === 0 && request.timeframe === "1w") bars = await loadRemoteWeekly(request.symbol);
    const fromMs = request.fromMs ?? 0;
    return bars
      .filter((c) => c.time * 1000 >= fromMs && c.time * 1000 < request.toMs)
      .slice(-request.limit);
  };

  return {
    getSymbols: () => Promise.resolve(names.map(symbolSpec)),

    getCandles: async (request: CandleRequest): Promise<Candle[]> => {
      const url = buildKlineUrl(request);
      if (!url) return [];
      trackKline(request);
      const native = await fetchKlines(url);

      const olderRequest = olderHistoryRequest(request, native);
      if (!olderRequest) return native;
      const source = SYMBOL_MAP[request.symbol]?.olderHistory?.label;
      try {
        const older = await fetchOlder(olderRequest);
        return [...older.map((c) => ({ ...c, source })), ...native];
      } catch (err) {
        // The instrument's own bars are worth showing without the extension. A
        // page with none must reject: empty would read as the end of history.
        if (native.length === 0) throw err;
        console.warn("[binance] older history unavailable", err);
        return native;
      }
    },

    getQuote: async (symbol: string): Promise<Quote | null> => {
      const pair = toBinancePair(symbol);
      if (!pair) return null;
      const response = await doFetch(`${ENDPOINTS[market].rest}/ticker/bookTicker?symbol=${pair}`);
      if (!response.ok) return null;
      const data = (await response.json()) as { bidPrice?: string; askPrice?: string };
      if (data.bidPrice == null || data.askPrice == null) return null;
      return {
        symbol,
        bid: Number(data.bidPrice),
        ask: Number(data.askPrice),
        timestamp: Date.now(),
      };
    },

    subscribe: (handler: (event: MarketEvent) => void): Unsubscribe => {
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },

    connect: () => open(),

    disconnect: () => {
      closedByUs = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = null;
      socket?.close();
      socket = null;
      socketOpen = false;
      setState("disconnected");
    },

    getConnectionState: () => state,

    onConnectionChange: (listener) => {
      stateListeners.add(listener);
      listener(state);
      return () => {
        stateListeners.delete(listener);
      };
    },
  };
}

/**
 * Live Binance prices with the bundled paper-trading engine behind them.
 *
 * The engine needs to be told the price to mark positions and trigger resting
 * orders, so each incoming tick is forwarded to it — which is exactly the
 * composition you would write when pairing a real feed with your own
 * execution.
 */
export async function createBinancePaperAdapter(
  options: BinanceOptions = {},
): Promise<OpenChartsAdapter> {
  const [{ createDemoAdapter }, engine] = await Promise.all([
    import("../../src/adapter/demo.ts"),
    import("../../src/services/demo/engine.ts"),
  ]);

  const marketData = createBinanceMarketData(options);
  const paper = createDemoAdapter();

  marketData.subscribe((event) => {
    if (event.type !== "tick") return;
    engine.mark(event.symbol, (event.bid + event.ask) / 2);
  });

  return {
    name: "binance-paper",
    marketData,
    trading: paper.trading,
    storage: paper.storage,
  };
}
