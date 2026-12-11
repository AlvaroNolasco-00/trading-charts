# Render service

A local HTTP API that draws OpenCharts charts on demand. It is meant for
programs that need chart images, for example an AI agent that reads charts.
For each request it:

1. downloads the candles from the exchange's public API (ccxt, no login);
2. draws them with the same chart options, indicators and plugins as the
   terminal, in a headless Chromium;
3. returns the PNG, the indicator numbers and the pixel calibration of the image.

The numbers in the response come from the same functions that draw the chart
(`src/lib/indicators.ts`, the volume-profile plugin), so the image and the JSON
always agree.

## Run

```bash
pnpm install
pnpm exec playwright install chromium   # once
pnpm oc:serve                           # builds render.html, listens on 127.0.0.1:7420
```

| Env | Default | |
|---|---|---|
| `OC_RENDER_PORT` | `7420` | |
| `OC_RENDER_TOKEN` | unset | When set, API calls must send `X-OC-Token` |

The command-line client renders through the running service. When the service
is down, the client starts one in-process for that single call. That path is
slower, because Chromium has to launch first.

```bash
pnpm oc:render --exchange binance --par BTCUSDT --tf 4h --salida /tmp/oc
pnpm oc:render --help
```

## API

| Method | Path | |
|---|---|---|
| `GET` | `/health` | `{ ok, browser, port }` |
| `POST` | `/render` | Image + numbers + calibration |
| `POST` | `/datos` | Numbers only (no browser) |

Requests must use `Content-Type: application/json`.

### Request body

| Field | Default | |
|---|---|---|
| `exchange` | required | Any ccxt id: `binance`, `bingx`, `bitget`, `mexc`, `bybit`, `okx`… |
| `par` | required | `BTCUSDT`; `BTCUSDT.P` for the perpetual; `XAUUSD`, `USOIL`, `NAS100`; stock tickers (BingX `NCSK…` perpetuals) |
| `tf` | required | ccxt timeframe. `1m` is one minute and `1M` one month. Aliases: `S`/`1S`/`W` = week, `D` = day |
| `velas` | `300` | Visible bars (10–2000). 300 warm-up bars are fetched on top for the indicators |
| `perfil` | `260` | Volume profile over the last N bars, whatever is visible (e.g. `520` for an extended profile) |
| `perfil_intrabar` | `true` | Spread each bar's volume using a finer timeframe (4h uses 15m, 1h uses 5m, 1d uses 1h, 1w and 1M use 1d), like TradingView. Falls back to the chart bars, with a warning, when the exchange lacks that history |
| `mercado` | `auto` | `auto`, `spot` or `futuros` |
| `simbolo` | | Exact ccxt symbol, for when a pair matches more than one market |
| `hasta` | now | `"YYYY-MM-DD HH:MM"` (local time) or ISO. Cuts the candles at that date |
| `sesion` | `auto` | `auto` drops gold, silver, forex and commodity bars while New York is closed. `24h` keeps them |
| `ancho`, `alto` | `2460`, `1425` | Image size in pixels; the header strip is included in `alto` |
| `tema` | `dark` | `dark` or `light` |
| `indicadores` | `EMA,EMA2,SQZMOM,DMI` | Ids from `INDICATOR_REGISTRY` |
| `plugins` | `volume-profile` | Ids from `src/pages/trading/chartPlugins.ts` |

Market resolution, aliases and the session filter follow the trading
project's `capturar.py`, so both pick the same market and the same candles.

### Response

- `origen`: exchange, symbol, market, timeframe, first and last bar, whether
  the last bar is still open, session filter.
- `config`: indicator parameters (EMA 10/55, squeeze 20/20/1.5, DMI 14/14,
  key level 22, profile 400 rows / 40 %).
- `velas[]`: the visible bars. Each one has `fecha`, `ts` (ms), `o h l c v`,
  `ema10`, `ema55`, `sqz`, `sqz_color`, `sqz_puntos`, `adx`, `di_mas`,
  `di_menos` and `abierta`. With `/render`, each bar also has `x`, its centre
  in the image. Prices use the price decimals. Indicators carry spare
  precision (squeeze: price decimals + 3, DMI: 6), because the trading repo
  finds extremes and threshold crossings on them.
- `ultima`, `ultima_cerrada`: the last bar and the last closed bar.
- `perfil`: window (`velas`, `desde`, `hasta`), `intrabar` timeframe and
  bar count, `poc`, value area (`val`, `vah`), price range (`bajo`, `alto`)
  and row height (`alto_fila`). `volumenes` has the volume of each of the 400
  rows, lowest price first (row `i` spans `bajo + i * alto_fila`). The chart
  draws the same profile, with its box starting at the first bar of the window.
- `avisos[]`: warnings, for example a history too short for the EMA55.
- `/render` only:
  - `imagen` holds `png_base64`, `ancho` and `alto`.
  - `calibracion` holds the image calibration. All values are in image
    pixels with the header included.

  | Field | Meaning |
  |---|---|
  | `precio` | `y = b * price + c` |
  | `tiempo` | `epoch_seconds = m * x + n`, fitted by least squares |
  | `tiempo.residuo_max_px` | Largest error of that fit. It is large when bars have gaps, such as the session filter; then use the per-bar `x` instead |
  | `panel_precio` | Top and bottom of the candle pane |
  | `paneles` | Top and bottom of the squeeze and DMI bands (no volume band: the render hides volume) |
  | `escalas.squeeze`, `escalas.adx` | `y = b * value + c` for the squeeze histogram and the ADX line, which share a band |
  | `eje_x0` | Where the price axis starts |
  | `cabecera_px` | Height of the header strip |
  | `espaciado_px` | Distance between two bars |

The service never writes files. Callers save the PNG themselves, and the CLI
and the Python client do this for you.

The image layout:

- With the volume profile on, the candles end before the profile. The empty
  bars to the right leave 22% of the plot width free.
- Volume bars are hidden.
- On intraday timeframes the time axis shows local time, the same clock as
  `fecha`. Daily and longer bars are labelled by their UTC day.

## Security

- The service listens on `127.0.0.1` only.
- It only accepts a `Host` header of `127.0.0.1:<port>` or `localhost:<port>`,
  which blocks DNS rebinding.
- It rejects API calls that come with a foreign `Origin`, and requires
  `Content-Type: application/json`. A web page therefore cannot drive it.
- Exchange access goes through public endpoints only. No API keys are used.

## Use from the trading project

`capturar.py` in the trading repo gets every generated chart from `/render`:
the PNG goes to `crudas/<tf>.png`, and the numbers and calibration become the
`datos/<tf>_{velas,medida,perfil,adx}.json` files that `marcar.py`, `marcas.py`,
`recorte.py` and `vigia.py` read. Python keeps only the analysis: swings,
squeeze extremes and phases, profile zones, ADX crossings and extremes.

Before the switch, the analysis matched the old Pillow engine exactly
(swings, squeeze extremes, phases and releases, EMA and ADX crossings, ADX
deltas, POC/VAL/VAH and profile zones) on 6 of 7 cases. The one difference is
EMA seeding. OpenCharts starts from the SMA of the first N bars and the old
engine started from the first close. With the 300 warm-up bars this does not
show. With a short history (BingX stock perpetuals such as NVDA) the EMA
crossings differ.

## Keep it running (macOS)

Copy `docs/deploy/com.opencharts.render.plist` to `~/Library/LaunchAgents/`.
In the copy, replace `__OPENCHARTS_DIR__` with the repo path and `__HOME__`
with your home folder. Then load it:

```bash
launchctl load ~/Library/LaunchAgents/com.opencharts.render.plist
```

## Pieces

| File | |
|---|---|
| `render.html`, `src/render/` | Headless page: `window.__ocRender(spec)` returns the PNG and the calibration |
| `vite.render.config.ts` | Builds that page into `dist-render/` |
| `server/market.ts` | Pure helpers: timeframes, market resolution, session filter |
| `server/data.ts` | ccxt download with retries and the warm-up bars |
| `server/payload.ts` | Indicator numbers and the render spec |
| `server/render-service.ts` | HTTP server and Playwright |
| `scripts/opencharts-render.ts` | CLI |
| `src/__tests__/render-*.test.ts`, `e2e/render.spec.ts` | Tests |
