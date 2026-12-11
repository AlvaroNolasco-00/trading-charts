import type { FixedProfileSource } from "../lib/chart-plugins/volume-profile/visible-range-volume-profile.ts";
import type { IndicatorType } from "../lib/indicators.ts";

/**
 * Contract between the headless render page (render.html) and whoever drives
 * it (server/render-service.ts through Playwright, or an e2e test).
 *
 * The page exposes `window.__ocRender(spec)`; it draws the candles with the
 * same chart options, indicators and plugins as the terminal, captures the
 * canvas and returns the PNG plus the pixel calibration of the image.
 */

/** One OHLCV bar. `time` is the bar open in unix SECONDS (lightweight-charts). */
export interface RenderCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface RenderSpec {
  /** Header title, e.g. "BINANCE:BTC/USDT". */
  title: string;
  /** Timeframe label shown in the header, e.g. "4h", "1M". */
  timeframe: string;
  /** Bar length in seconds: drives time-axis labels and intraday-only plugins. */
  intervalSec: number;
  /** Extra header text (last OHLC, indicator values). */
  detail?: string;
  /** All bars, oldest first, including indicator warm-up before the visible ones. */
  candles: RenderCandle[];
  /** How many of the newest bars are in view. */
  visibleBars: number;
  /** Empty bars to the right of the last candle. */
  rightOffset?: number;
  indicators: IndicatorType[];
  /** Plugin ids from src/pages/trading/chartPlugins.ts (e.g. "volume-profile"). */
  plugins: string[];
  /**
   * Volume profile input (bars + price range), anchored to the last N bars.
   * Without it the "volume-profile" plugin profiles the visible range.
   */
  volumeProfile?: FixedProfileSource;
  /** Final image size in CSS pixels, header strip included. */
  width: number;
  height: number;
  theme: "dark" | "light";
  /** Price decimals for the price axis. */
  priceDecimals: number;
}

/** Vertical band [top, bottom] in image pixels. */
export type Band = [number, number];

/**
 * Pixel calibration of the returned image (image pixels, header included).
 * price: y = b * price + c. time: unixSeconds = m * x + n (least squares over
 * the visible bars; `x` gives the exact per-bar position when bars have gaps).
 */
export interface RenderCalibration {
  imageWidth: number;
  imageHeight: number;
  headerPx: number;
  /** x where the right price axis starts (plot area is [0, priceAxisX)). */
  priceAxisX: number;
  pricePane: Band;
  /** Indicator bands below the candles, keyed by indicator id (no volume: the render hides it). */
  bands: Record<string, Band>;
  price: { b: number; c: number };
  /** Value scale of each band indicator drawn (SQZMOM histogram, DMI ADX line): y = b * value + c. */
  scales: Partial<Record<"SQZMOM" | "DMI", { b: number; c: number }>>;
  time: { m: number; n: number; maxResidualPx: number };
  /** x of each visible bar centre, oldest first (null if off-screen). */
  x: (number | null)[];
  barSpacingPx: number;
  /** Bar indices (into spec.candles) in view; the volume profile uses exactly these. */
  visibleRange: { from: number; to: number };
}

export interface RenderOutput {
  /** PNG, base64 without the data: prefix. */
  png: string;
  calibration: RenderCalibration;
}

declare global {
  interface Window {
    __ocRender?: (spec: RenderSpec) => Promise<RenderOutput>;
    __ocReady?: boolean;
  }
}
