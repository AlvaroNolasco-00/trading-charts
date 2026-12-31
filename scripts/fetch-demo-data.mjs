#!/usr/bin/env node
/**
 * Seed real historical OHLC for the OpenCharts demo feed.
 *
 * Pulls candles from Binance's public klines endpoint (no API key required)
 * and writes them to src/services/demo/data/<SYMBOL>_<tf>.json.
 *
 * The data is REAL market history — OpenCharts never ships synthetic candles.
 * The demo feed (services/demo/feed.ts) replays a tail slice of these real
 * bars as the "live" stream, time-shifted to the present at runtime.
 *
 * Usage: node scripts/fetch-demo-data.mjs [SYMBOL ...]
 *
 * With no arguments every symbol is refetched. Name symbols (e.g. `AVAXUSD`)
 * to fetch only those and leave the other bundled files untouched.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(__dirname, "..", "src", "services", "demo", "data");

// Display symbol -> Binance trading pair.
const SYMBOLS = {
  BTCUSD: "BTCUSDT",
  ETHUSD: "ETHUSDT",
  SOLUSD: "SOLUSDT",
  BNBUSD: "BNBUSDT",
  XRPUSD: "XRPUSDT",
  ADAUSD: "ADAUSDT",
  AVAXUSD: "AVAXUSDT",
  DOTUSD: "DOTUSDT",
  LTCUSD: "LTCUSDT",
  QNTUSD: "QNTUSDT",
  RUNEUSD: "RUNEUSDT",
  HBARUSD: "HBARUSDT",
  PAXGUSD: "PAXGUSDT",
};

// Display symbol -> Binance USDⓈ-M perpetual. Gold, US index ETFs and US stocks
// are not listed on spot, only as TradFi perpetuals on Binance Futures.
const FUTURES_SYMBOLS = {
  XAUUSD: "XAUUSDT",
  SPY: "SPYUSDT",
  QQQ: "QQQUSDT",
  NVDA: "NVDAUSDT",
  GOOGL: "GOOGLUSDT",
  EBAY: "EBAYUSDT",
  MELI: "MELIUSDT",
  ORCL: "ORCLUSDT",
  ANT: "ANTUSDT",
};

// Display symbol -> Binance Alpha market. Ondo tokenized stocks are only listed
// there, named by token id (ALPHA_692 is NVDAon).
const ALPHA_SYMBOLS = {
  NVDAONUSD: "ALPHA_692USDT",
};

const ALL_SYMBOLS = { ...SYMBOLS, ...FUTURES_SYMBOLS, ...ALPHA_SYMBOLS };

// Terminal timeframe -> Binance interval (identical strings here).
const TIMEFRAMES = ["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w"];

const LIMIT = 1000;
const API = "https://api.binance.com/api/v3/klines";
const FUTURES_API = "https://fapi.binance.com/fapi/v1/klines";
const ALPHA_API = "https://www.binance.com/bapi/defi/v1/public/alpha-trade/klines";

/** Map a raw Binance kline row to the terminal's Candle shape (time in seconds). */
function toCandle(row) {
  return {
    time: Math.floor(row[0] / 1000),
    open: Number(row[1]),
    high: Number(row[2]),
    low: Number(row[3]),
    close: Number(row[4]),
    volume: Number(row[5]),
  };
}

async function fetchPair(pair, interval, api = API) {
  const url = `${api}?symbol=${pair}&interval=${interval}&limit=${LIMIT}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${pair} ${interval}: HTTP ${res.status}`);
  const body = await res.json();
  // Alpha wraps the klines as `{ data }`; spot and futures return them bare.
  const rows = Array.isArray(body) ? body : body.data;
  if (!Array.isArray(rows)) throw new Error(`${pair} ${interval}: no klines in response`);
  return rows.map(toCandle);
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  const manifest = { symbols: Object.keys(ALL_SYMBOLS), timeframes: TIMEFRAMES, generatedAt: new Date().toISOString() };
  const requested = process.argv.slice(2).map((s) => s.toUpperCase());
  const unknown = requested.filter((s) => !(s in ALL_SYMBOLS));
  if (unknown.length > 0) throw new Error(`Unknown symbol(s): ${unknown.join(", ")}`);
  const selected = Object.entries(ALL_SYMBOLS).filter(([display]) => requested.length === 0 || requested.includes(display));
  for (const [display, pair] of selected) {
    const api = display in FUTURES_SYMBOLS ? FUTURES_API : display in ALPHA_SYMBOLS ? ALPHA_API : API;
    for (const tf of TIMEFRAMES) {
      const candles = await fetchPair(pair, tf, api);
      const file = join(OUT_DIR, `${display}_${tf}.json`);
      await writeFile(file, JSON.stringify(candles));
      console.log(`${display} ${tf}: ${candles.length} bars`);
    }
  }
  await writeFile(join(OUT_DIR, "manifest.json"), JSON.stringify(manifest, null, 2));
  console.log("Done.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
