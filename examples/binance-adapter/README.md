# Live market data from Binance

A working `OpenChartsAdapter` in one file — real prices, real candles, no API
key, and no changes to the terminal itself.

It exists to prove the adapter contract is implementable against a real
backend. If your exchange or broker has a REST endpoint for candles and a
socket for quotes, this is roughly the shape of the work.

## Run it

```bash
VITE_ADAPTER=binance npm run dev
```

The terminal boots against live Binance prices. Trading stays on the bundled
paper engine, so you can place orders against a live market without risking
anything.

## What it implements

| Contract | How |
| --- | --- |
| `getSymbols()` | A fixed map of six USD pairs → Binance's USDT pairs |
| `getCandles()` | `GET /api/v3/klines`, honouring `limit`, `fromMs` and `toMs` |
| `getQuote()` | `GET /api/v3/ticker/bookTicker` |
| `subscribe()` | `wss://stream.binance.com/stream` combined `@bookTicker` streams |
| `connect()` / `disconnect()` | Socket lifecycle with capped exponential-backoff reconnect |
| `onConnectionChange()` | Drives the terminal's connection indicator |

`createBinancePaperAdapter()` then composes that feed with the bundled paper
engine. The only glue needed is forwarding each tick to `engine.mark()`, so the
engine can mark positions to market and trigger resting orders — the same thing
you would do when pairing a live feed with your own execution.

## Two details worth copying

**Timestamps are seconds, not milliseconds.** Binance returns milliseconds;
`klineToCandle` divides. The conformance suite checks this, because a
millisecond timestamp renders as a chart fifty thousand years in the future.

**`toMs` is exclusive.** Binance's `endTime` is inclusive, so the adapter
subtracts a millisecond. Without it, the boundary bar comes back on every page
of scroll-back history and the chart accumulates duplicates. The conformance
suite caught exactly this when the adapter was first written.

## Stock history

The stock and ETF perpetuals were listed long after the shares themselves.
`stock-history.ts` adds the shares as symbols of their own, such as `GOOGL.US`,
from the bars that `pnpm run fetch:history` saves to `public/history`: daily
ones, grouped into weeks for `1w`, and hourly ones for the last two years,
grouped into `4h` from each session's open. A symbol is listed only if its file
is there or a database is configured.

`stock-tail.ts` continues them from the day after the last saved one with the
perpetual's bars, live. It keeps only the regular sessions of Binance's
`tradingSchedule` (holidays and early closes included, for a week back and
ahead; New York weekday hours beyond that). The perpetual trades under 1% of the
shares' volume, so theirs is estimated with the ratio of the last ten saved
sessions. That ratio can halve or double within months: refresh the history often.

### History from your own database

`supabase-history.ts` reads a `velas` table in a Supabase project: `fuente`,
`simbolo`, `tf` (`1h`, `4h`, `1d`, `1w`; a timeframe without rows shows an empty
chart), `ts`, `o`, `h`, `l`, `c`, `v`. Rows are read where `fuente = 'yahoo'`.

## User accounts

`supabase-session.ts` implements the adapter's `account` with that same project:
email and password sign-up, and an admin who approves each account from the
account dialog. Until then an account sees what a signed-out visitor sees.

1. Create the `velas` table and a `duenos` table (`user_id uuid primary key`),
   both with row-level security on.
2. Add your own user to `duenos`: it becomes the first admin.
3. Run the files in `supabase/migrations` in order. `supabase/tests/run.sh`
   checks their access rules in a throwaway local Postgres database.
4. In Authentication, allow new users to sign up. Supabase's built-in email only
   reaches members of your project, so without an SMTP server also turn off
   "Confirm email". Emails are then unverified: approve only people you expect.

`supabase-storage.ts` keeps the drawings and chart settings of approved accounts in
`app_documentos`. Each account has its own copy on the device, so edits work without
network and are merged when it returns.

The publishable key ships in the app, so **row-level security is the only thing
protecting the data**.

## Verify your own adapter

```bash
npm run test -- binance-adapter        # offline: mapping, streaming, reconnect
OC_LIVE_TESTS=1 npm run test -- binance-live   # against the real API
```

The live run is opt-in so CI never fails because an exchange was slow or
rate-limited the runner.

## Before you ship this

- Binance restricts access from some jurisdictions and rate-limits by IP.
- Symbols and tick sizes are hardcoded here. A production adapter should read
  `/api/v3/exchangeInfo` and derive tick size from the symbol filters.
- Ticks are best bid/ask, not trades. Swap to `@trade` or `@aggTrade` if you
  want last-traded prices.
- There is no authentication, because nothing here needs it. Real order
  placement would need signed requests and a key you never put in the browser.
