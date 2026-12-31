import type { CandleRequest, MarketDataSource, MarketEvent } from "../../src/adapter/types.ts";
import type { Candle } from "../../src/services/schemas.ts";
import {
  clampLimit,
  type createStockHistory,
  dailyToWeekly,
  DAY_S,
  groupBars,
  hourlyToFourHour,
  STOCK_HISTORY,
} from "./stock-history.ts";

/**
 * Continues the shares' saved bars with those of their Binance perpetual, live,
 * from the day after the last saved one, as a single chart.
 *
 * The perpetual follows the share within about 0.1%, but it trades day and
 * night and with under 1% of the volume. So only its regular-session bars are
 * used, and their volume is an estimate: the perpetual's, multiplied by how
 * much more the shares traded over the last saved days. That ratio drifts by a
 * factor of two or three within months, so the estimate is only good near the
 * last download, which replaces the days it covers.
 */

const SCHEDULE_URL = "https://fapi.binance.com/fapi/v1/tradingSchedule";
const SCHEDULE_TTL_MS = 6 * 3_600_000;
/** Sessions open at half past, so half an hour is the longest bar that fits them. */
const TAIL_TIMEFRAME = "30m";
/** Seconds that one request of 1000 half hours covers. */
const PAGE_S = 1_000 * 1_800;

interface Schedule {
  /** Times the schedule knows about, seconds; outside them the usual hours apply. */
  from: number;
  to: number;
  regular: { open: number; close: number }[];
}

const newYork = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const dayOf = (time: number) => Math.floor(time / DAY_S) * DAY_S;

/** Open of the regular session that `time` belongs to, or null outside of one. */
export function sessionOpen(time: number, schedule: Schedule | null): number | null {
  if (schedule && time >= schedule.from && time < schedule.to) {
    return schedule.regular.find((s) => time >= s.open && time < s.close)?.open ?? null;
  }
  const parts = Object.fromEntries(newYork.formatToParts(time * 1000).map((p) => [p.type, p.value]));
  if (parts.weekday === "Sat" || parts.weekday === "Sun") return null;
  const sinceOpen = Number(parts.hour) * 60 + Number(parts.minute) - (9 * 60 + 30);
  return sinceOpen >= 0 && sinceOpen < 390 ? time - sinceOpen * 60 : null;
}

/** How many shares trade for each one of the perpetual, over the days both have. */
export function volumeRatio(shares: readonly Candle[], perpetual: readonly Candle[]): number {
  const volumeByDay = (bars: readonly Candle[]) => {
    const days = new Map<number, number>();
    for (const bar of bars) days.set(dayOf(bar.time), (days.get(dayOf(bar.time)) ?? 0) + bar.volume);
    return days;
  };
  const perpetualDays = volumeByDay(perpetual);
  let traded = 0;
  let matched = 0;
  for (const [day, volume] of volumeByDay(shares)) {
    const other = perpetualDays.get(day);
    if (!other) continue;
    traded += volume;
    matched += other;
  }
  return traded > 0 && matched > 0 ? traded / matched : 1;
}

/** The end of a charted timeframe, to rebuild its last bar on every live update. */
interface Tail {
  ticker: string;
  symbol: string;
  timeframe: string;
  /** First day taken from the perpetual, seconds. */
  from: number;
  ratio: number;
  saved: Candle[];
}

/** Regular-session half hours of a perpetual, oldest first. */
interface Feed {
  since: number;
  /** Newest bar that was requested rather than streamed: there may be a gap after it. */
  complete: number;
  bars: Candle[];
}

export function createStockTail(
  history: ReturnType<typeof createStockHistory>,
  live: MarketDataSource,
  doFetch: typeof fetch,
) {
  let schedule: Schedule | null = null;
  let scheduleAt = Number.NEGATIVE_INFINITY;
  const tails = new Map<string, Tail>();
  const feeds = new Map<string, Feed>();

  /** US market sessions of the past and next week, with holidays and early closes. */
  const refreshSchedule = async (): Promise<void> => {
    if (Date.now() - scheduleAt < SCHEDULE_TTL_MS) return;
    try {
      const response = await doFetch(SCHEDULE_URL);
      if (!response.ok) return;
      const body = (await response.json()) as {
        marketSchedules?: { EQUITY?: { sessions?: { startTime: number; endTime: number; type: string }[] } };
      };
      const sessions = body.marketSchedules?.EQUITY?.sessions ?? [];
      if (sessions.length === 0) return;
      schedule = {
        from: Math.min(...sessions.map((s) => s.startTime)) / 1000,
        to: Math.max(...sessions.map((s) => s.endTime)) / 1000,
        regular: sessions
          .filter((s) => s.type === "REGULAR")
          .map((s) => ({ open: s.startTime / 1000, close: s.endTime / 1000 })),
      };
      scheduleAt = Date.now();
    } catch {
      // The usual hours are used until the next request asks again.
    }
  };

  /** The perpetual's half hours since `start`, asking only for those not loaded yet. */
  const loadHalfHours = async (ticker: string, start: number, follow: boolean): Promise<Candle[]> => {
    const before = feeds.get(ticker);
    const requests: Promise<Candle[]>[] = [];
    const now = Date.now() / 1000;
    for (let from = before && before.since <= start ? before.complete : start; from <= now; from += PAGE_S) {
      const isLast = from + PAGE_S > now;
      requests.push(
        live.getCandles({
          symbol: ticker,
          timeframe: TAIL_TIMEFRAME,
          limit: 1_000,
          fromMs: from * 1000,
          // Without `toMs` the feed also streams the bar that is forming.
          ...(isLast && follow ? {} : { toMs: (from + PAGE_S) * 1000 }),
        }),
      );
    }
    const loaded = (await Promise.all(requests)).flat();
    const byTime = new Map(feeds.get(ticker)?.bars.map((bar) => [bar.time, bar]));
    for (const bar of loaded) if (sessionOpen(bar.time, schedule) !== null) byTime.set(bar.time, bar);
    const bars = [...byTime.values()].sort((a, b) => a.time - b.time);
    feeds.set(ticker, {
      since: Math.min(start, before?.since ?? start),
      complete: Math.max(loaded.at(-1)?.time ?? start, before?.complete ?? start),
      bars,
    });
    return bars;
  };

  /** `saved` bars followed by those that the perpetual's half hours add up to. */
  const join = ({ timeframe, ticker, from, ratio, saved }: Tail): Candle[] => {
    const halfHours = (feeds.get(ticker)?.bars ?? [])
      .filter((bar) => bar.time >= from)
      .map((bar) => ({ ...bar, volume: Math.round(bar.volume * ratio) }));
    if (timeframe === "1d" || timeframe === "1w") {
      const days = groupBars(halfHours, ({ time }) => dayOf(time));
      // The saved week may be the current one, which the new days complete.
      return timeframe === "1d" ? [...saved, ...days] : dailyToWeekly([...saved, ...days]);
    }
    const hours = groupBars(halfHours, ({ time }) => {
      const open = sessionOpen(time, schedule) ?? time;
      return open + Math.floor((time - open) / 3_600) * 3_600;
    });
    return [...saved, ...(timeframe === "4h" ? hourlyToFourHour(hours) : hours)];
  };

  return {
    getCandles: async (request: CandleRequest): Promise<Candle[]> => {
      const { symbol, timeframe, fromMs = 0, toMs = Number.POSITIVE_INFINITY } = request;
      const [recent, saved] = await Promise.all([
        history.recent(symbol, timeframe).catch(() => []),
        history.getCandles(request),
      ]);
      const [first, last] = [recent[0], recent.at(-1)];
      // Nothing saved, e.g. signed out: a chart of the perpetual alone would mislead.
      if (!first || !last) return saved;
      const from = dayOf(last.time) + DAY_S;
      if (toMs <= from * 1000) return saved;

      const ticker = STOCK_HISTORY[symbol]!.ticker;
      const follow = request.toMs == null;
      try {
        await refreshSchedule();
        const halfHours = await loadHalfHours(ticker, dayOf(first.time), follow);
        const tail = { ticker, symbol, timeframe, from, ratio: volumeRatio(recent, halfHours), saved };
        if (follow) tails.set(`${symbol}:${timeframe}`, { ...tail, saved: saved.slice(-1) });
        return join(tail)
          .filter(({ time }) => time * 1000 >= fromMs && time * 1000 < toMs)
          .slice(-clampLimit(request.limit));
      } catch {
        // The saved bars are still worth showing without the latest ones.
        return saved;
      }
    },

    /** The shares' own live bars that an event of the perpetual changes. */
    eventsFrom: (event: MarketEvent): MarketEvent[] => {
      if (event.type !== "candle" || event.timeframe !== TAIL_TIMEFRAME) return [];
      const { open, high, low, close, volume, timestamp: time } = event;
      const bars = feeds.get(event.symbol)?.bars;
      const last = bars?.at(-1);
      if (!bars || (last && time < last.time) || sessionOpen(time, schedule) === null) return [];
      if (last?.time === time) bars.pop();
      bars.push({ time, open, high, low, close, volume });

      return [...tails.values()].flatMap((tail) => {
        if (tail.ticker !== event.symbol || time < tail.from) return [];
        const bar = join(tail).at(-1)!;
        return {
          type: "candle" as const,
          symbol: tail.symbol,
          timeframe: tail.timeframe,
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
          volume: bar.volume,
          timestamp: bar.time,
        };
      });
    },
  };
}
