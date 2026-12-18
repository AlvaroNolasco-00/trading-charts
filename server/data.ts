import ccxt, { type Exchange } from "ccxt";
import {
  barEndMs,
  filterSession,
  followsSession,
  InputError,
  type MarketKind,
  normalizeTf,
  parseUntil,
  resolveMarket,
  tfSeconds,
} from "./market.ts";
import { chartProfileInput, type ProfileInput } from "./payload.ts";

/**
 * Candle download for the render service: public ccxt endpoints, no login.
 * Same rules as capturar.py (`bajar`, `pedir`, `resolver`): spot unless the
 * pair is a perpetual, 300 warm-up bars before the visible ones, New York
 * session filter for gold/forex/commodities.
 */

export interface Bar {
  ts: number; // open time, ms
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface FetchRequest {
  exchange: string;
  par: string;
  tf: string;
  /** Visible bars (the warm-up is added on top). */
  velas?: number;
  mercado?: MarketKind;
  /** Exact ccxt symbol, when the pair is ambiguous. */
  simbolo?: string;
  /** Cut the candles at this date ("YYYY-MM-DD HH:MM" local, or ISO). */
  hasta?: string;
  sesion?: "auto" | "24h";
  /** Candles supplied by the caller, `[ts_ms, open, high, low, close, volume][]`: nothing is downloaded. */
  barras?: number[][];
  /** Finer candles for the volume profile (same shape) and their timeframe, ccxt name. */
  barras_perfil?: number[][];
  tf_perfil?: string;
  /** Where the supplied candles come from (a provider the caller reads, not a ccxt exchange). */
  origen?: SuppliedOrigin;
}

export interface SuppliedOrigin {
  exchange?: string;
  simbolo?: string;
  id?: string;
  base?: string;
  mercado?: "spot" | "futuros";
  /** The caller already dropped the candles with the market closed (gold, forex). */
  sesion_aplicada?: boolean;
}

export interface MarketCandles {
  exchange: string;
  symbol: string;
  id: string;
  base: string;
  market: "spot" | "futuros";
  tf: string;
  bars: Bar[];
  session: boolean;
  removedBySession: number;
  untilMs: number;
  lastOpen: boolean;
  /** Set when the candles came in the request body: the profile uses these bars, no download. */
  supplied?: { profileBars: Bar[]; profileTf: string };
}

export const WARMUP = 300;
/** Bars the volume profile covers, counted back from the last one (capturar.py --perfil). */
export const DEFAULT_PROFILE_BARS = 260;
/** Finer timeframe whose bars spread the profile volume (capturar.py INTRABAR, in ccxt names). */
export const INTRABAR: Record<string, string> = {
  "1M": "1d", "1w": "1d", "3d": "1h", "1d": "1h", "12h": "1h", "8h": "15m", "6h": "15m",
  "4h": "15m", "2h": "5m", "1h": "5m", "30m": "1m", "15m": "1m", "5m": "1m",
};
export const MAX_VISIBLE = 2000;
const SESSION_EXTRA = 1.5;
const RETRY_WAIT_S = [2, 4, 8, 16, 32];
const MARKETS_TTL_MS = 6 * 3600_000;

/** Upstream (exchange) failure, reported as 502 by the service. */
export class UpstreamError extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      // Network, rate limit, "try again later" (BingX 100410): back off and retry.
      if (err instanceof ccxt.OperationFailed && i < RETRY_WAIT_S.length) {
        await sleep(RETRY_WAIT_S[i]! * 1000);
        continue;
      }
      throw err;
    }
  }
}

const cache = new Map<string, { ex: Exchange; loadedAt: number }>();

async function openExchange(name: string): Promise<Exchange> {
  const id = name.trim().toLowerCase();
  if (!(ccxt.exchanges as string[]).includes(id)) {
    throw new InputError(`exchange "${name}" is not in ccxt (e.g. binance, bingx, bitget, mexc, bybit, okx)`);
  }
  let entry = cache.get(id);
  if (!entry) {
    const Ctor = (ccxt as unknown as Record<string, new (cfg: object) => Exchange>)[id]!;
    entry = { ex: new Ctor({ enableRateLimit: true }), loadedAt: 0 };
    cache.set(id, entry);
  }
  if (Date.now() - entry.loadedAt > MARKETS_TTL_MS) {
    const ex = entry.ex;
    await withRetry(() => ex.loadMarkets(entry!.loadedAt > 0));
    entry.loadedAt = Date.now();
  }
  return entry.ex;
}

async function downloadBars(ex: Exchange, symbol: string, tf: string, sinceMs: number, untilMs: number): Promise<Bar[]> {
  const byTs = new Map<number, number[]>();
  let since = Math.max(0, Math.floor(sinceMs));
  let seen = 0;
  for (let page = 0; page < 200; page++) {
    const batch = (await withRetry(() => ex.fetchOHLCV(symbol, tf, since, 1000))) as number[][];
    const inRange = batch.filter((v) => v[0]! >= since && v[0]! <= untilMs);
    if (inRange.length === 0) break;
    for (const v of inRange) byTs.set(v[0]!, v);
    const last = inRange[inRange.length - 1]![0]!;
    if (last >= untilMs || byTs.size === seen) break;
    seen = byTs.size;
    since = last + 1;
  }
  if (byTs.size === 0) {
    // Some exchanges reject a `since` earlier than the listing date.
    const batch = (await withRetry(() => ex.fetchOHLCV(symbol, tf, undefined, 1000))) as number[][];
    for (const v of batch) if (v[0]! <= untilMs) byTs.set(v[0]!, v);
  }
  return [...byTs.values()]
    .sort((a, b) => a[0]! - b[0]!)
    .map((v) => ({ ts: v[0]!, open: v[1]!, high: v[2]!, low: v[3]!, close: v[4]!, volume: v[5] ?? 0 }))
    .filter((b) => [b.open, b.high, b.low, b.close].every(Number.isFinite));
}

/** Validate `[ts,o,h,l,c,v][]` from the request body: finite, sorted by time, one per timestamp. */
export function parseSuppliedBars(raw: unknown, what: string): Bar[] {
  if (!Array.isArray(raw)) throw new InputError(`${what} must be an array of [ts, open, high, low, close, volume]`);
  const byTs = new Map<number, Bar>();
  for (const row of raw) {
    if (!Array.isArray(row) || row.length < 5) throw new InputError(`${what}: each bar needs [ts, open, high, low, close, volume]`);
    const [ts, open, high, low, close, volume] = row.map(Number) as [number, number, number, number, number, number?];
    if (![ts, open, high, low, close].every(Number.isFinite)) continue;
    byTs.set(ts, { ts, open, high, low, close, volume: Number.isFinite(volume) ? volume! : 0 });
  }
  return [...byTs.values()].sort((a, b) => a.ts - b.ts);
}

/** Candles the caller already downloaded (non-ccxt providers): same output as a download. */
function suppliedCandles(req: FetchRequest, tf: string, untilMs: number): MarketCandles {
  const total = Math.floor(req.velas ?? 300) + WARMUP;
  const bars = parseSuppliedBars(req.barras, "barras")
    .filter((b) => b.ts <= untilMs)
    .slice(-total);
  if (bars.length === 0) throw new InputError("barras has no candles up to the requested date");
  const o = req.origen ?? {};
  const symbol = o.simbolo ?? req.par;
  const last = bars[bars.length - 1]!;
  const profileTf = req.tf_perfil ? normalizeTf(req.tf_perfil) : INTRABAR[tf] ?? tf;
  return {
    exchange: o.exchange ?? req.exchange,
    symbol,
    id: o.id ?? symbol,
    base: o.base ?? req.par,
    market: o.mercado ?? "spot",
    tf,
    bars,
    session: !!o.sesion_aplicada,
    removedBySession: 0,
    untilMs,
    lastOpen: barEndMs(last.ts, tf) > untilMs,
    supplied: { profileBars: req.barras_perfil ? parseSuppliedBars(req.barras_perfil, "barras_perfil") : [], profileTf },
  };
}

export async function fetchCandles(req: FetchRequest): Promise<MarketCandles> {
  if (!req.exchange || !req.par || !req.tf) throw new InputError("exchange, par and tf are required");
  const tf = normalizeTf(req.tf);
  const visible = Math.floor(req.velas ?? 300);
  if (!(visible >= 10 && visible <= MAX_VISIBLE)) throw new InputError(`velas must be 10..${MAX_VISIBLE}`);
  const untilMs = req.hasta ? parseUntil(req.hasta) : Date.now();
  if (req.barras != null) return suppliedCandles(req, tf, untilMs);

  const ex = await openExchange(req.exchange);
  const m = resolveMarket(ex.markets as never, req.par, req.mercado ?? "auto", req.simbolo);
  if (!ex.has.fetchOHLCV) throw new InputError(`${ex.id} has no public candles (fetchOHLCV)`);
  const sec = tfSeconds(tf);
  const total = visible + WARMUP;
  const session = (req.sesion ?? "auto") === "auto" && followsSession(m.base || m.symbol) && sec <= 86_400;
  const since = tf === "1w" || tf === "1M" ? 0 : untilMs - total * sec * 1000 * (session ? SESSION_EXTRA : 1);

  let bars: Bar[];
  try {
    bars = await downloadBars(ex, m.symbol, tf, since, untilMs);
  } catch (err) {
    throw new UpstreamError(`${ex.id} ${m.symbol} ${tf}: ${(err as Error).message}`);
  }
  if (bars.length === 0) throw new UpstreamError(`${ex.id} returned no ${tf} candles for ${m.symbol}`);
  let removedBySession = 0;
  if (session) {
    const f = filterSession(bars, sec);
    bars = f.bars;
    removedBySession = f.removed;
  }
  bars = bars.slice(-total);
  const last = bars[bars.length - 1]!;

  return {
    exchange: ex.id,
    symbol: m.symbol,
    id: m.id,
    base: m.base,
    market: m.type === "spot" ? "spot" : "futuros",
    tf,
    bars,
    session,
    removedBySession,
    untilMs,
    lastOpen: barEndMs(last.ts, tf) > untilMs,
  };
}

/**
 * Volume profile input for the last `nBars` chart bars: their price range, and
 * the volume of the finer INTRABAR timeframe inside them (as capturar.py does).
 * Falls back to the chart bars, with a warning, when the exchange has no
 * intrabar history covering the window.
 */
export async function fetchProfile(mc: MarketCandles, nBars: number, intrabar = true): Promise<ProfileInput> {
  const base = chartProfileInput(mc, nBars);
  const itf = mc.supplied?.profileTf ?? INTRABAR[mc.tf];
  if (!intrabar || !itf) return base;
  const first = base.chartFromTs;
  const end = barEndMs(mc.bars[mc.bars.length - 1]!.ts, mc.tf);
  if (mc.supplied) {
    // Candles came in the body: the profile uses the bars the caller sent, never a download.
    const bars = mc.supplied.profileBars.filter((b) => b.ts >= first && b.ts < end);
    if (bars.length === 0 || bars[0]!.ts > first + tfSeconds(mc.tf) * 1000) {
      return { ...base, warning: `perfil con velas ${mc.tf} (sin barras_perfil ${itf} que cubran la ventana)` };
    }
    return { ...base, bars, tf: itf };
  }
  try {
    const ex = await openExchange(mc.exchange);
    let bars = (await downloadBars(ex, mc.symbol, itf, first, mc.untilMs)).filter((b) => b.ts >= first && b.ts < end);
    if (mc.session) bars = filterSession(bars, tfSeconds(itf)).bars;
    if (bars.length === 0 || bars[0]!.ts > first + tfSeconds(mc.tf) * 1000) throw new Error("sin historia intrabar");
    return { ...base, bars, tf: itf };
  } catch (err) {
    return { ...base, warning: `perfil con velas ${mc.tf} (no hubo ${itf}: ${(err as Error).message})` };
  }
}

/** Drop cached exchange instances (tests, shutdown). */
export async function closeExchanges(): Promise<void> {
  for (const { ex } of cache.values()) await ex.close?.();
  cache.clear();
}
