#!/usr/bin/env node
/**
 * Download daily stock history for the live Binance adapter.
 *
 * Binance only listed its stock perpetuals in 2026. This saves the real daily
 * bars of the underlying shares to public/history/<SYMBOL>.json, and the
 * adapter uses them for the period before each perpetual existed.
 *
 * The source is Yahoo Finance's unofficial chart endpoint. It sends no CORS
 * headers, so the browser cannot call it, and its data is not ours to
 * redistribute: public/history is gitignored, and each user downloads a copy.
 *
 * Prices are split-adjusted as of the download. Run it again after a split.
 *
 * Usage: pnpm run fetch:history [SYMBOL ...]
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "history");
const API = "https://query1.finance.yahoo.com/v8/finance/chart";
const DAY = 86_400;

// Must match the `olderHistory: { file: true }` entries in binance-adapter.ts.
const SYMBOLS = ["SPY", "QQQ", "NVDA", "GOOGL", "EBAY", "MELI"];

const round = (n) => Math.round(n * 1e4) / 1e4;

async function fetchDaily(symbol) {
  const now = Math.floor(Date.now() / 1000);
  // Explicit bounds: `range=max` silently returns coarser bars.
  const res = await fetch(`${API}/${symbol}?interval=1d&period1=0&period2=${now}`, {
    headers: { "User-Agent": "Mozilla/5.0" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const result = (await res.json()).chart?.result?.[0];
  const quote = result?.indicators?.quote?.[0];
  if (!result?.timestamp || !quote) throw new Error("no bars in response");
  if (result.meta?.dataGranularity !== "1d") throw new Error(`got ${result.meta?.dataGranularity} bars`);

  const today = Math.floor(now / DAY) * DAY;
  const bars = [];
  result.timestamp.forEach((t, i) => {
    // Yahoo stamps the session open; Binance daily bars open at 00:00 UTC.
    const time = Math.floor(t / DAY) * DAY;
    const ohlc = [quote.open[i], quote.high[i], quote.low[i], quote.close[i]];
    // Null rows are days without data; today's session may still be trading.
    if (time >= today || !ohlc.every(Number.isFinite)) return;
    bars.push([time, ...ohlc.map(round), quote.volume[i] ?? 0]);
  });
  if (bars.length === 0) throw new Error("no usable bars");
  return bars;
}

const requested = process.argv.slice(2).map((s) => s.toUpperCase());
const unknown = requested.filter((s) => !SYMBOLS.includes(s));
if (unknown.length > 0) {
  console.error(`Unknown symbol(s): ${unknown.join(", ")}. Known: ${SYMBOLS.join(", ")}`);
  process.exit(1);
}

await mkdir(OUT_DIR, { recursive: true });
await Promise.all(
  (requested.length > 0 ? requested : SYMBOLS).map(async (symbol) => {
    try {
      const bars = await fetchDaily(symbol);
      await writeFile(join(OUT_DIR, `${symbol}.json`), JSON.stringify(bars));
      console.log(`${symbol}: ${bars.length} days from ${new Date(bars[0][0] * 1000).toISOString().slice(0, 10)}`);
    } catch (err) {
      console.error(`${symbol}: ${err.message}`);
      process.exitCode = 1;
    }
  }),
);
