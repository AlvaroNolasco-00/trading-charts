import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBinanceMarketData } from "../../examples/binance-adapter/binance-adapter";
import { sessionOpen, volumeRatio } from "../../examples/binance-adapter/stock-tail";
import type { MarketEvent } from "../adapter/types";

const at = (month: number, day: number, hour = 0, minute = 0) => Date.UTC(2026, month - 1, day, hour, minute) / 1000;
const HALF_HOUR = 1_800;

/** Wednesday 23 is saved; Thursday 24 closes early, Friday 25 is a holiday and Monday 28 is open. */
const SAVED_DAYS = [at(12, 21), at(12, 22), at(12, 23)].map((t) => [t, 100, 110, 90, 105, 1_000]);
const SAVED_HOURS = [at(12, 23, 19, 30), at(12, 23, 20, 30)].map((t) => [t, 100, 110, 90, 105, 100]);
const session = (open: number, close: number, type = "REGULAR") => ({ startTime: open * 1000, endTime: close * 1000, type });
const SCHEDULE = {
  marketSchedules: {
    EQUITY: {
      sessions: [
        session(at(12, 23, 14, 30), at(12, 23, 21)),
        session(at(12, 24, 14, 30), at(12, 24, 18)),
        session(at(12, 24, 22), at(12, 28, 1), "NO_TRADING"),
        session(at(12, 28, 14, 30), at(12, 28, 21)),
      ],
    },
  },
};

class FakeSocket {
  static last: FakeSocket;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  constructor() {
    FakeSocket.last = this;
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {}
}

/**
 * The perpetual trades around the clock, one unit of volume per half hour: 13 per
 * full session. So a unit is worth 1000 / 13 shares by the saved day, and 200 / 13
 * by the saved hours.
 */
function setup({ now = at(12, 28, 15, 10), schedule = 200, klines = 200, files = true } = {}) {
  vi.setSystemTime(now * 1000);
  const requests: URLSearchParams[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
    const raw = String(input);
    if (raw.startsWith("/history/")) {
      return files
        ? Response.json(raw.includes("_1h") ? SAVED_HOURS : SAVED_DAYS)
        : new Response("", { status: 404 });
    }
    const url = new URL(raw);
    if (url.pathname.endsWith("tradingSchedule")) return Response.json(SCHEDULE, { status: schedule });
    requests.push(url.searchParams);
    const rows = [];
    const to = Math.min(now * 1000, Number(url.searchParams.get("endTime") ?? Number.POSITIVE_INFINITY));
    const start = Math.ceil(Number(url.searchParams.get("startTime")) / 1000 / HALF_HOUR) * HALF_HOUR;
    for (let t = start; t * 1000 <= to && rows.length < 1_000; t += HALF_HOUR) {
      rows.push([t * 1000, "106", "108", "104", "107", "1"]);
    }
    return Response.json(rows, { status: klines });
  }) as unknown as typeof fetch;
  const data = createBinanceMarketData({
    symbols: ["ORCL.US"],
    fetchImpl,
    historyBaseUrl: "/history",
    webSocketImpl: FakeSocket as unknown as typeof WebSocket,
  });
  const bars = async (timeframe: string, range: { limit?: number; fromMs?: number; toMs?: number } = {}) =>
    (await data.getCandles({ symbol: "ORCL.US", timeframe, ...range })).map((c) => [c.time, c.volume]);
  return { data, bars, requests };
}

beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"] }));
afterEach(() => void vi.useRealTimers());

describe("shares continued with their perpetual", () => {
  it("adds only regular sessions after the last saved day", async () => {
    const { bars } = setup();
    expect(await bars("1d")).toEqual([
      [at(12, 21), 1_000],
      [at(12, 22), 1_000],
      [at(12, 23), 1_000],
      [at(12, 24), 7 * 77],
      [at(12, 28), 2 * 77],
    ]);
  });

  it("aligns hours with the session, like the saved ones", async () => {
    const { bars } = setup();
    expect((await bars("1h")).slice(2)).toEqual([
      [at(12, 24, 14, 30), 2 * 15],
      [at(12, 24, 15, 30), 2 * 15],
      [at(12, 24, 16, 30), 2 * 15],
      [at(12, 24, 17, 30), 15],
      [at(12, 28, 14, 30), 2 * 15],
    ]);
    expect((await bars("4h")).slice(1)).toEqual([
      [at(12, 24, 14, 30), 7 * 15],
      [at(12, 28, 14, 30), 2 * 15],
    ]);
  });

  it("completes the saved week instead of repeating it", async () => {
    // The files hold days; grouped, the saved week is Monday 21 to Wednesday 23.
    expect(await setup().bars("1w")).toEqual([
      [at(12, 21), 3_000 + 7 * 77],
      [at(12, 28), 2 * 77],
    ]);
  });

  it("honours the window and limit, and asks for nothing before the tail", async () => {
    const { bars, requests } = setup();
    expect(await bars("1d", { toMs: at(12, 24) * 1000 })).toHaveLength(3);
    expect(requests).toHaveLength(0);
    expect((await bars("1d", { limit: 2 })).map(([t]) => t)).toEqual([at(12, 24), at(12, 28)]);
    expect((await bars("1d", { fromMs: at(12, 23) * 1000, toMs: at(12, 28) * 1000 })).map(([t]) => t)).toEqual([
      at(12, 23), at(12, 24),
    ]);
  });

  it("pages through a long tail", async () => {
    // 40 days of half hours are more than one request returns.
    const { bars, requests } = setup({ now: at(12, 23) + 40 * 86_400 });
    const times = (await bars("1d")).map(([t]) => t as number);
    expect(requests.length).toBeGreaterThan(1);
    expect(new Set(times).size).toBe(times.length);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(times.at(-1)).toBe(Date.UTC(2027, 0, 29) / 1000);
  });

  it("shows the saved bars when Binance fails, and nothing when there are none", async () => {
    expect(await setup({ klines: 500 }).bars("1d")).toHaveLength(3);
    const empty = setup({ files: false });
    expect(await empty.bars("1d")).toEqual([]);
    expect(empty.requests).toHaveLength(0);
  });

  it("falls back to New York hours without the schedule", async () => {
    // It cannot know about the early close and the holiday.
    expect((await setup({ schedule: 500 }).bars("1d")).map(([t]) => t).slice(3)).toEqual([
      at(12, 24), at(12, 25), at(12, 28),
    ]);
  });

  it("asks again only for what is new", async () => {
    const { bars, requests } = setup();
    const first = await bars("1d");
    await bars("4h");
    expect(requests.map((r) => Number(r.get("startTime")) / 1000)).toEqual([at(12, 21), at(12, 28, 15)]);
    expect(await bars("1d")).toEqual(first);
  });

  it("compares volumes over the days both have", () => {
    const bar = (time: number, volume: number) => ({ time, open: 1, high: 1, low: 1, close: 1, volume });
    const shares = [bar(at(12, 21), 500), bar(at(12, 22), 1_000), bar(at(12, 23), 3_000)];
    const perpetual = [bar(at(12, 22, 15), 4), bar(at(12, 23, 15), 6), bar(at(12, 23, 16), 10), bar(at(12, 24, 15), 99)];
    expect(volumeRatio(shares, perpetual)).toBe(200);
    expect(volumeRatio(shares, [])).toBe(1);
  });

  it("follows daylight saving time", () => {
    expect(sessionOpen(at(7, 15, 13, 30), null)).toBe(at(7, 15, 13, 30));
    expect(sessionOpen(at(7, 15, 20), null)).toBeNull();
    expect(sessionOpen(at(12, 15, 13, 30), null)).toBeNull();
    expect(sessionOpen(at(12, 15, 20, 30), null)).toBe(at(12, 15, 14, 30));
  });

  it("streams the forming bar of every charted timeframe, in session only", async () => {
    const { data, bars } = setup();
    const events: MarketEvent[] = [];
    data.subscribe((e) => events.push(e));
    data.connect!();
    await bars("1d");
    await bars("1h");
    FakeSocket.last.onopen!();
    expect(FakeSocket.last.sent.join()).toContain("orclusdt@kline_30m");

    const frame = (time: number, close: string, v: string) =>
      FakeSocket.last.onmessage!({
        data: JSON.stringify({
          data: { e: "kline", k: { t: time * 1000, s: "ORCLUSDT", i: "30m", o: "107", h: "120", l: "105", c: close, v } },
        }),
      });
    const shares = () => events.splice(0).filter((e) => e.symbol === "ORCL.US");

    frame(at(12, 28, 15), "118", "5");
    expect(shares()).toEqual([
      { type: "candle", symbol: "ORCL.US", timeframe: "1d", open: 106, high: 120, low: 104, close: 118, volume: 6 * 77, timestamp: at(12, 28) },
      { type: "candle", symbol: "ORCL.US", timeframe: "1h", open: 106, high: 120, low: 104, close: 118, volume: 15 + 77, timestamp: at(12, 28, 14, 30) },
    ]);
    frame(at(12, 28, 15, 30), "119", "1");
    expect(shares().map((e) => e.type === "candle" && [e.timeframe, e.volume, e.timestamp])).toEqual([
      ["1d", 7 * 77, at(12, 28)],
      ["1h", 15, at(12, 28, 15, 30)],
    ]);
    frame(at(12, 28, 21), "150", "9");
    expect(shares()).toEqual([]);
  });
});
