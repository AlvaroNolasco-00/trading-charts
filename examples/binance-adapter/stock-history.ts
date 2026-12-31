import type { CandleRequest } from "../../src/adapter/types.ts";
import type { Candle } from "../../src/services/schemas.ts";
import type { createSupabaseHistory } from "./supabase-history.ts";

/**
 * Bars of the real shares behind Binance's stock perpetuals, from 1h to 1w,
 * which were only listed in 2026. They are symbols of their own because the two
 * markets trade very different volumes, so mixing them in one chart misleads.
 *
 * The bars come from the files that `pnpm run fetch:history` saves, or from the
 * user's own database. They end at the last download; stock-tail.ts adds the rest.
 * Yahoo serves hourly bars for the last two years only, so 1h and 4h start later.
 */
export const STOCK_HISTORY: Record<
  string,
  { ticker: string; label: string; tickSize: number; category: string }
> = {
  "SPY.US": { ticker: "SPY", label: "S&P 500 ETF shares + Binance (1h+)", tickSize: 0.01, category: "INDICES" },
  "QQQ.US": { ticker: "QQQ", label: "Nasdaq-100 ETF shares + Binance (1h+)", tickSize: 0.01, category: "INDICES" },
  "NVDA.US": { ticker: "NVDA", label: "NVIDIA shares + Binance (1h+)", tickSize: 0.01, category: "STOCKS" },
  "GOOGL.US": { ticker: "GOOGL", label: "Alphabet shares + Binance (1h+)", tickSize: 0.01, category: "STOCKS" },
  "EBAY.US": { ticker: "EBAY", label: "eBay shares + Binance (1h+)", tickSize: 0.01, category: "STOCKS" },
  "MELI.US": { ticker: "MELI", label: "MercadoLibre shares + Binance (1h+)", tickSize: 0.01, category: "STOCKS" },
  "ORCL.US": { ticker: "ORCL", label: "Oracle shares + Binance (1h+)", tickSize: 0.01, category: "STOCKS" },
};

/** One saved file, and how its bars become those of a timeframe. */
interface BarSource {
  suffix: string;
  group?: (bars: readonly Candle[]) => Candle[];
}

const SOURCES: Record<string, BarSource> = {
  "1h": { suffix: "_1h" },
  "4h": { suffix: "_1h", group: hourlyToFourHour },
  "1d": { suffix: "" },
  "1w": { suffix: "", group: dailyToWeekly },
};

const PROBE_TIMEOUT_MS = 5_000;

/** One bar in a `public/history` file: open time (s, UTC), OHLC, volume. */
export type HistoryRow = [number, number, number, number, number, number];

export const DAY_S = 86_400;
const FOUR_HOURS_S = 4 * 3_600;

/** Bars to return for a request, within the 1000 that Binance also allows. */
export const clampLimit = (limit = 500) => Math.min(1000, Math.max(1, Math.floor(limit)));

/** Merge consecutive bars that share the open time `openOf` gives them. */
export function groupBars(bars: readonly Candle[], openOf: (bar: Candle) => number): Candle[] {
  const groups: Candle[] = [];
  for (const bar of bars) {
    const time = openOf(bar);
    const group = groups.at(-1);
    if (group?.time !== time) {
      groups.push({ ...bar, time });
      continue;
    }
    group.high = Math.max(group.high, bar.high);
    group.low = Math.min(group.low, bar.low);
    group.close = bar.close;
    group.volume += bar.volume;
  }
  return groups;
}

/** Group daily bars into weeks that open on Monday 00:00 UTC, as Binance's do. */
export function dailyToWeekly(days: readonly Candle[]): Candle[] {
  return groupBars(days, (day) => {
    // 1970-01-01 was a Thursday, three days after a Monday.
    const dayIndex = Math.floor(day.time / DAY_S);
    return (dayIndex - ((dayIndex + 3) % 7)) * DAY_S;
  });
}

/**
 * Group hourly bars into 4h ones counted from each session's open, so a day has
 * two: four hours and the rest. UTC-aligned bars would split the session in
 * three and move with daylight saving time.
 */
export function hourlyToFourHour(hours: readonly Candle[]): Candle[] {
  let sessionOpen = Number.NEGATIVE_INFINITY;
  return groupBars(hours, ({ time }) => {
    // A US session never crosses midnight UTC.
    if (Math.floor(time / DAY_S) !== Math.floor(sessionOpen / DAY_S)) sessionOpen = time;
    return sessionOpen + Math.floor((time - sessionOpen) / FOUR_HOURS_S) * FOUR_HOURS_S;
  });
}

/** A dev server answers a missing file with index.html and a 200. */
const isJson = (response: Response) => response.headers.get("content-type")?.includes("json") ?? false;

export function createStockHistory(
  doFetch: typeof fetch,
  baseUrl: string,
  database?: ReturnType<typeof createSupabaseHistory>,
) {
  const fileUrl = (name: string) => `${baseUrl}/${name}.json`;
  const files = new Map<string, Promise<Candle[]>>();

  /** A file's bars; empty when it was never downloaded. */
  const loadFile = (name: string): Promise<Candle[]> => {
    const cached = files.get(name);
    if (cached) return cached;
    const load = (async () => {
      const response = await doFetch(fileUrl(name));
      if (response.status === 404 || (response.ok && !isJson(response))) return [];
      if (!response.ok) throw new Error(`History file failed: ${response.status}`);
      const rows = (await response.json()) as HistoryRow[];
      return rows.map(([time, open, high, low, close, volume]) => ({ time, open, high, low, close, volume }));
    })();
    files.set(name, load);
    // A failure is not remembered, so the next request tries again.
    load.catch(() => files.delete(name));
    return load;
  };

  return {
    /** Whether the symbol has a source, so that one without bars is not listed. */
    isAvailable: async (symbol: string): Promise<boolean> => {
      const stock = STOCK_HISTORY[symbol];
      if (!stock) return false;
      if (await database?.isAvailable()) return true;
      try {
        const response = await doFetch(fileUrl(stock.ticker), {
          method: "HEAD",
          signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        });
        return response.ok && isJson(response);
      } catch {
        return false;
      }
    },

    /** The newest bars, about two weeks, of the kind a timeframe is built from: hours or days. */
    recent: async (symbol: string, timeframe: string): Promise<Candle[]> => {
      const stock = STOCK_HISTORY[symbol];
      const source = SOURCES[timeframe];
      if (!stock || !source) return [];
      const saved = await loadFile(`${stock.ticker}${source.suffix}`);
      const [base, limit] = source.suffix === "_1h" ? ["1h", 70] : ["1d", 10];
      if (saved.length > 0) return saved.slice(-limit);
      return (await database?.load(stock.ticker, base, { limit, toMs: Date.now() })) ?? [];
    },

    getCandles: async (request: CandleRequest): Promise<Candle[]> => {
      const stock = STOCK_HISTORY[request.symbol];
      const source = SOURCES[request.timeframe];
      if (!stock || !source) return [];
      const range = {
        limit: clampLimit(request.limit),
        fromMs: request.fromMs,
        toMs: request.toMs ?? Date.now(),
      };
      const saved = await loadFile(`${stock.ticker}${source.suffix}`);
      if (saved.length === 0) return database?.load(stock.ticker, request.timeframe, range) ?? [];
      const bars = source.group ? source.group(saved) : saved;
      const fromMs = range.fromMs ?? 0;
      return bars
        .filter((c) => c.time * 1000 >= fromMs && c.time * 1000 < range.toMs)
        .slice(-range.limit);
    },
  };
}
