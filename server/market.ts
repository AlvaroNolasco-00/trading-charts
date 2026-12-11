/**
 * Pure market helpers for the render service: timeframe names, market
 * resolution, the New York session filter and date formatting.
 *
 * Ported from the trading project's capturar.py so both pick the same market
 * and the same candles. No ccxt or Node imports here, so it is unit-testable
 * (src/__tests__/render-market.test.ts).
 */

/** Timeframes accepted as-is (ccxt names). "1m" is one MINUTE, "1M" one month. */
const CCXT_TFS = new Set([
  "1m", "3m", "5m", "15m", "30m",
  "1h", "2h", "4h", "6h", "8h", "12h",
  "1d", "3d", "1w", "1M",
]);

/** Aliases (case-insensitive). S/1S = semana, as in the trading repo. */
const TF_ALIASES: Record<string, string> = {
  M: "1M", "1MES": "1M", "1MO": "1M", "1MONTH": "1M",
  W: "1w", "1W": "1w", S: "1w", "1S": "1w",
  D: "1d", "1D": "1d",
  "4H": "4h", "1H": "1h",
};

export class InputError extends Error {}

/** Normalize a timeframe to its ccxt name, or throw InputError. */
export function normalizeTf(tf: string): string {
  const t = String(tf ?? "").trim();
  if (CCXT_TFS.has(t)) return t;
  const alias = TF_ALIASES[t.toUpperCase()];
  if (alias) return alias;
  throw new InputError(
    `timeframe "${tf}" not supported. Use ccxt names (1m = minute, 1M = month): ${[...CCXT_TFS].join(", ")}`,
  );
}

/** Nominal bar length in seconds (a month counts as 30 days). */
export function tfSeconds(tf: string): number {
  const m = /^(\d+)([mhdwM])$/.exec(tf);
  if (!m) throw new InputError(`bad timeframe "${tf}"`);
  const n = Number(m[1]);
  const unit = { m: 60, h: 3600, d: 86_400, w: 604_800, M: 2_592_000 }[m[2] as "m" | "h" | "d" | "w" | "M"];
  return n * unit;
}

/** Close time (ms) of the bar opened at tsMs. Months end on the 1st of the next month, UTC. */
export function barEndMs(tsMs: number, tf: string): number {
  if (tf.endsWith("M")) {
    const d = new Date(tsMs);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + Number(tf.slice(0, -1)), 1);
  }
  return tsMs + tfSeconds(tf) * 1000;
}

// ── Market resolution ────────────────────────────────────────────────────────

/** Fields of a ccxt market that resolution needs. */
export interface MarketLike {
  symbol: string;
  id: string;
  base: string;
  quote: string;
  type?: string;
  active?: boolean;
  linear?: boolean;
}

export type MarketKind = "auto" | "spot" | "futuros";

/** Alternative bases: gold, oil and BingX index perpetuals (same as capturar.py ALIAS_PAR). */
export const PAIR_ALIASES: Record<string, string[]> = {
  XAUUSD: ["NCCOGOLD2USD", "XAUT", "PAXG"],
  GOLD: ["NCCOGOLD2USD", "XAUT", "PAXG"],
  USOIL: ["NCCO1OILWTI2USD"],
  WTI: ["NCCO1OILWTI2USD"],
  UKOIL: ["NCCO1OILBRENT2USD"],
  NAS100: ["NCSINASDAQ1002USD"],
  NDX: ["NCSINASDAQ1002USD"],
};

/**
 * Pick the market for a pair, like capturar.py `resolver`: spot first unless
 * the pair ends in ".P" (perpetual) or `kind` says otherwise; USDT quote and
 * linear contracts preferred; aliases and BingX NCSK/NCSI/NCCO/NCFX bases tried
 * when there is no exact match. `symbol` (exact ccxt symbol) wins if given.
 */
export function resolveMarket(
  markets: Record<string, MarketLike>,
  pair: string,
  kind: MarketKind = "auto",
  symbol?: string,
): MarketLike {
  if (symbol) {
    const m = markets[symbol];
    if (!m) throw new InputError(`${symbol} does not exist on this exchange`);
    return m;
  }
  const up = pair.toUpperCase();
  const perp = up.endsWith(".P");
  const p = (perp ? up.slice(0, -2) : up).replace(/[/\-_]/g, "").split(":")[0]!;
  const types = kind === "spot" ? ["spot"] : kind === "futuros" ? ["swap"] : perp ? ["swap"] : ["spot", "swap"];
  const active = Object.values(markets).filter(
    (m) => m.active !== false && types.includes(m.type ?? ""),
  );
  const rank = (m: MarketLike): [number, number, number] => [
    types.indexOf(m.type ?? ""),
    m.quote !== "USDT" ? 1 : 0,
    // capturar.py ranks `not m.get('linear', True)`: spot (linear None) and inverse last.
    m.linear ? 0 : 1,
  ];
  const best = (list: MarketLike[]) =>
    [...list].sort((a, b) => {
      const ra = rank(a);
      const rb = rank(b);
      return ra[0] - rb[0] || ra[1] - rb[1] || ra[2] - rb[2];
    })[0]!;

  const exact = active.filter(
    (m) => (m.base + m.quote).toUpperCase() === p || m.id.toUpperCase().replace(/[-_]/g, "") === p,
  );
  if (exact.length) return best(exact);

  const ticker = p.replace(/USDT$/, "").replace(/USD$/, "");
  const bases = [
    ...(PAIR_ALIASES[p] ?? []),
    ...(PAIR_ALIASES[ticker] ?? []),
    ticker,
    `NCSK${ticker}2USD`,
    `NCSI${ticker}2USD`,
    `NCCO${ticker}2USD`,
    `NCFX${ticker}2USD`,
  ];
  for (const b of bases) {
    const c = active.filter((m) => m.base.toUpperCase() === b && ["USDT", "USDC", "USD"].includes(m.quote));
    if (c.length) return best(c);
  }
  const similar = [
    ...new Set(active.filter((m) => ticker && m.base.toUpperCase().includes(ticker)).map((m) => m.symbol)),
  ]
    .sort()
    .slice(0, 15);
  throw new InputError(
    `${pair} not found (${types.join("/")}).` +
      (similar.length ? ` Similar: ${similar.join(", ")}. Pass simbolo.` : ""),
  );
}

// ── New York session filter (gold, silver, forex, commodities) ───────────────

const SESSION_RE = /^(XAU|XAG|NCCO|NCFX)/i;

/** True for symbols that follow a market with a weekend close (capturar.py con_sesion). */
export function followsSession(symbolOrBase: string): boolean {
  return SESSION_RE.test(String(symbolOrBase).split("/")[0] ?? "");
}

const NY_PARTS = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  weekday: "short",
  hour: "numeric",
  hourCycle: "h23",
});
const WEEKDAY: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };

/** Market closed at that instant: Fri 17:00 to Sun 18:00 New York, and 17:00-18:00 daily. */
export function closedInNewYork(ms: number): boolean {
  let wd = 0;
  let hh = 0;
  for (const part of NY_PARTS.formatToParts(new Date(ms))) {
    if (part.type === "weekday") wd = WEEKDAY[part.value] ?? 0;
    if (part.type === "hour") hh = Number(part.value) % 24;
  }
  return wd === 5 || (wd === 4 && hh >= 17) || (wd === 6 && hh < 18) || hh === 17;
}

/** True when the bar [ts, ts + sec) spends at least half its length with the market open. */
export function barOpenInSession(tsMs: number, sec: number): boolean {
  const step = Math.min(sec, 3600);
  const k = Math.max(1, Math.floor(sec / step));
  let open = 0;
  for (let i = 0; i < k; i++) if (!closedInNewYork(tsMs + i * step * 1000)) open++;
  return open * 2 >= k;
}

/** Drop bars with the market closed. Weekly and monthly bars are left alone. */
export function filterSession<T extends { ts: number }>(bars: T[], sec: number): { bars: T[]; removed: number } {
  if (sec > 86_400 || bars.length === 0) return { bars, removed: 0 };
  const kept = bars.filter((b) => barOpenInSession(b.ts, sec));
  return { bars: kept, removed: bars.length - kept.length };
}

// ── Formatting ───────────────────────────────────────────────────────────────

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * "YYYY-MM-DD HH:MM" like capturar.py `fecha`: local time for intraday bars,
 * the exchange's UTC day for daily and longer bars (as TradingView dates them).
 */
export function formatDate(tsMs: number, utc: boolean): string {
  const d = new Date(tsMs);
  return utc
    ? `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
    : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Price decimals by magnitude (capturar.py `decimales`). */
export function priceDecimals(p: number): number {
  const a = Math.abs(p);
  return a >= 10 ? 2 : a >= 0.1 ? 4 : 6;
}

/** Parse "YYYY-MM-DD HH:MM" (local time) or any ISO string. Throws InputError. */
export function parseUntil(s: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?$/.exec(s.trim());
  const ms = m
    ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0)).getTime()
    : Date.parse(s);
  if (!Number.isFinite(ms)) throw new InputError(`bad date "${s}" (use "YYYY-MM-DD HH:MM")`);
  return ms;
}
