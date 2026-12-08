/**
 * Technical Indicator Calculations
 * Pure functions for computing chart indicators from OHLCV candle data.
 */

export interface CandleData {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface IndicatorPoint {
  time: number;
  value: number;
}

/**
 * Coerce a period to a usable positive integer, or null when it is unusable.
 *
 * Without this a zero, negative, fractional or missing period indexed off the
 * front of the candle array (`candles[-1]!.close`) and threw inside render,
 * which the ErrorBoundary turns into a blank terminal. Registry entries are
 * fixed today, but adding an indicator is a documented extension point.
 */
function validPeriod(period: number | undefined | null, min = 1): number | null {
  if (period == null || !Number.isFinite(period)) return null;
  const floored = Math.floor(period);
  return floored >= min ? floored : null;
}

// ── Simple Moving Average ────────────────────────────────────
export function sma(candles: CandleData[], period: number): IndicatorPoint[] {
  const result: IndicatorPoint[] = [];
  const p = validPeriod(period);
  if (p === null || candles.length < p) return result;
  period = p;

  let sum = 0;
  for (let i = 0; i < period; i++) sum += candles[i]!.close;

  result.push({ time: candles[period - 1]!.time, value: sum / period });

  for (let i = period; i < candles.length; i++) {
    sum += candles[i]!.close - candles[i - period]!.close;
    result.push({ time: candles[i]!.time, value: sum / period });
  }
  return result;
}

// ── Exponential Moving Average ───────────────────────────────
export function ema(candles: CandleData[], period: number): IndicatorPoint[] {
  const result: IndicatorPoint[] = [];
  const p = validPeriod(period);
  if (p === null || candles.length < p) return result;
  period = p;

  const k = 2 / (period + 1);

  // Seed with SMA
  let sum = 0;
  for (let i = 0; i < period; i++) sum += candles[i]!.close;
  let prev = sum / period;
  result.push({ time: candles[period - 1]!.time, value: prev });

  for (let i = period; i < candles.length; i++) {
    prev = candles[i]!.close * k + prev * (1 - k);
    result.push({ time: candles[i]!.time, value: prev });
  }
  return result;
}

/**
 * Wilder's RSI from average gain/loss. A flat stretch has no gains *and* no
 * losses — that is neutral (50), not maximally overbought, which is what the
 * bare `avgLoss === 0 → 100` rule used to report.
 */
function rsiFrom(avgGain: number, avgLoss: number): number {
  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  return 100 - 100 / (1 + avgGain / avgLoss);
}

// ── Relative Strength Index ──────────────────────────────────
export function rsi(candles: CandleData[], period = 14): IndicatorPoint[] {
  const result: IndicatorPoint[] = [];
  const p = validPeriod(period);
  if (p === null || candles.length < p + 1) return result;
  period = p;

  let avgGain = 0;
  let avgLoss = 0;

  // First period
  for (let i = 1; i <= period; i++) {
    const change = candles[i]!.close - candles[i - 1]!.close;
    if (change > 0) avgGain += change;
    else avgLoss += Math.abs(change);
  }
  avgGain /= period;
  avgLoss /= period;

  result.push({ time: candles[period]!.time, value: rsiFrom(avgGain, avgLoss) });

  for (let i = period + 1; i < candles.length; i++) {
    const change = candles[i]!.close - candles[i - 1]!.close;
    const gain = change > 0 ? change : 0;
    const loss = change < 0 ? Math.abs(change) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    result.push({ time: candles[i]!.time, value: rsiFrom(avgGain, avgLoss) });
  }
  return result;
}

// ── MACD ─────────────────────────────────────────────────────
export interface MACDResult {
  macd: IndicatorPoint[];
  signal: IndicatorPoint[];
  histogram: IndicatorPoint[];
}

export function macd(
  candles: CandleData[],
  fastPeriod = 12,
  slowPeriod = 26,
  signalPeriod = 9,
): MACDResult {
  const fast = validPeriod(fastPeriod);
  const slow = validPeriod(slowPeriod);
  const signalLen = validPeriod(signalPeriod);
  if (fast === null || slow === null || signalLen === null) {
    return { macd: [], signal: [], histogram: [] };
  }
  signalPeriod = signalLen;
  const fastEma = ema(candles, fast);
  const slowEma = ema(candles, slow);

  // Align by time
  const slowTimes = new Map(slowEma.map((p) => [p.time, p.value]));
  const macdLine: IndicatorPoint[] = [];
  for (const fp of fastEma) {
    const sv = slowTimes.get(fp.time);
    if (sv !== undefined) {
      macdLine.push({ time: fp.time, value: fp.value - sv });
    }
  }

  // Signal line = EMA of MACD line
  const signalLine: IndicatorPoint[] = [];
  if (macdLine.length >= signalPeriod) {
    const k = 2 / (signalPeriod + 1);
    let sum = 0;
    for (let i = 0; i < signalPeriod; i++) sum += macdLine[i]!.value;
    let prev = sum / signalPeriod;
    signalLine.push({ time: macdLine[signalPeriod - 1]!.time, value: prev });

    for (let i = signalPeriod; i < macdLine.length; i++) {
      prev = macdLine[i]!.value * k + prev * (1 - k);
      signalLine.push({ time: macdLine[i]!.time, value: prev });
    }
  }

  // Histogram = MACD - Signal
  const signalTimes = new Map(signalLine.map((p) => [p.time, p.value]));
  const histogram: IndicatorPoint[] = [];
  for (const mp of macdLine) {
    const sv = signalTimes.get(mp.time);
    if (sv !== undefined) {
      histogram.push({ time: mp.time, value: mp.value - sv });
    }
  }

  return { macd: macdLine, signal: signalLine, histogram };
}

// ── Bollinger Bands ──────────────────────────────────────────
export interface BollingerResult {
  upper: IndicatorPoint[];
  middle: IndicatorPoint[];
  lower: IndicatorPoint[];
}

export function bollingerBands(
  candles: CandleData[],
  period = 20,
  stdDevMultiplier = 2,
): BollingerResult {
  const upper: IndicatorPoint[] = [];
  const middle: IndicatorPoint[] = [];
  const lower: IndicatorPoint[] = [];

  const p = validPeriod(period);
  if (p === null || candles.length < p) return { upper, middle, lower };
  period = p;

  for (let i = period - 1; i < candles.length; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) sum += candles[j]!.close;
    const avg = sum / period;

    let variance = 0;
    for (let j = i - period + 1; j <= i; j++) {
      variance += (candles[j]!.close - avg) ** 2;
    }
    const stdDev = Math.sqrt(variance / period);

    const t = candles[i]!.time;
    middle.push({ time: t, value: avg });
    upper.push({ time: t, value: avg + stdDevMultiplier * stdDev });
    lower.push({ time: t, value: avg - stdDevMultiplier * stdDev });
  }

  return { upper, middle, lower };
}

// ── Average True Range ───────────────────────────────────────
export function atr(candles: CandleData[], period = 14): IndicatorPoint[] {
  const result: IndicatorPoint[] = [];
  const p = validPeriod(period);
  if (p === null || candles.length < p + 1) return result;
  period = p;

  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const tr = Math.max(
      candles[i]!.high - candles[i]!.low,
      Math.abs(candles[i]!.high - candles[i - 1]!.close),
      Math.abs(candles[i]!.low - candles[i - 1]!.close),
    );
    trs.push(tr);
  }

  let sum = 0;
  for (let i = 0; i < period; i++) sum += trs[i]!;
  let prev = sum / period;
  result.push({ time: candles[period]!.time, value: prev });

  for (let i = period; i < trs.length; i++) {
    prev = (prev * (period - 1) + trs[i]!) / period;
    result.push({ time: candles[i + 1]!.time, value: prev });
  }
  return result;
}

// ── Stochastic Oscillator ────────────────────────────────────
export interface StochasticResult {
  k: IndicatorPoint[];
  d: IndicatorPoint[];
}

export function stochastic(candles: CandleData[], kPeriod = 14, dPeriod = 3): StochasticResult {
  const kLine: IndicatorPoint[] = [];
  const kLen = validPeriod(kPeriod);
  const dLen = validPeriod(dPeriod);
  if (kLen === null || dLen === null || candles.length < kLen) return { k: [], d: [] };
  kPeriod = kLen;
  dPeriod = dLen;

  for (let i = kPeriod - 1; i < candles.length; i++) {
    let highest = -Infinity;
    let lowest = Infinity;
    for (let j = i - kPeriod + 1; j <= i; j++) {
      if (candles[j]!.high > highest) highest = candles[j]!.high;
      if (candles[j]!.low < lowest) lowest = candles[j]!.low;
    }
    const range = highest - lowest;
    const kVal = range === 0 ? 50 : ((candles[i]!.close - lowest) / range) * 100;
    kLine.push({ time: candles[i]!.time, value: kVal });
  }

  // %D = SMA of %K
  const dLine: IndicatorPoint[] = [];
  if (kLine.length >= dPeriod) {
    let sum = 0;
    for (let i = 0; i < dPeriod; i++) sum += kLine[i]!.value;
    dLine.push({ time: kLine[dPeriod - 1]!.time, value: sum / dPeriod });
    for (let i = dPeriod; i < kLine.length; i++) {
      sum += kLine[i]!.value - kLine[i - dPeriod]!.value;
      dLine.push({ time: kLine[i]!.time, value: sum / dPeriod });
    }
  }

  return { k: kLine, d: dLine };
}

// ── Volume Weighted Average Price ────────────────────────────
export function vwap(candles: CandleData[]): IndicatorPoint[] {
  const result: IndicatorPoint[] = [];
  let cumVolPrice = 0;
  let cumVol = 0;

  for (const c of candles) {
    const typicalPrice = (c.high + c.low + c.close) / 3;
    const vol = Number.isFinite(c.volume) && (c.volume ?? 0) > 0 ? c.volume! : 0;
    cumVolPrice += typicalPrice * vol;
    cumVol += vol;
    // Before any volume has traded VWAP is just the typical price — dividing by
    // a zero denominator produced NaN and broke the whole series.
    result.push({ time: c.time, value: cumVol > 0 ? cumVolPrice / cumVol : typicalPrice });
  }
  return result;
}

// ── Squeeze Momentum (LazyBear) ──────────────────────────────

export type SqueezeState = "on" | "off" | "none";
/** up-rising, up-falling, down-falling, down-rising (lime, green, red, maroon). */
export type SqueezeTone = "upRising" | "upFalling" | "downFalling" | "downRising";

export interface SqueezePoint {
  time: number;
  value: number;
  tone: SqueezeTone;
  squeeze: SqueezeState;
}

function windowMean(values: number[], end: number, len: number): number {
  let sum = 0;
  for (let i = end - len + 1; i <= end; i++) sum += values[i]!;
  return sum / len;
}

/** Population standard deviation, as Pine's `stdev`. */
function windowStdev(values: number[], end: number, len: number): number {
  const mean = windowMean(values, end, len);
  let acc = 0;
  for (let i = end - len + 1; i <= end; i++) acc += (values[i]! - mean) ** 2;
  return Math.sqrt(acc / len);
}

/** Pine `linreg(src, len, 0)`: the least-squares line's value at the newest bar. */
function linregLast(values: number[], end: number, len: number): number {
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;
  for (let k = 0; k < len; k++) {
    const y = values[end - len + 1 + k]!;
    sumX += k;
    sumY += y;
    sumXY += k * y;
    sumXX += k * k;
  }
  const denom = len * sumXX - sumX * sumX;
  const slope = denom === 0 ? 0 : (len * sumXY - sumX * sumY) / denom;
  const intercept = (sumY - slope * sumX) / len;
  return intercept + slope * (len - 1);
}

/**
 * Squeeze Momentum Indicator, matching LazyBear's TradingView script
 * (SQZMOM_LB) with its default inputs.
 *
 * Kept faithful to the original, including its quirk: the Bollinger Band width
 * uses the Keltner multiplier (`multKC`), not the BB multiplier, so results
 * line up with what TradingView shows. True range is used for the KC.
 */
export function squeezeMomentum(
  candles: CandleData[],
  length = 20,
  lengthKC = 20,
  multKC = 1.5,
): SqueezePoint[] {
  const len = validPeriod(length);
  const lenKC = validPeriod(lengthKC);
  if (len == null || lenKC == null || !Number.isFinite(multKC)) return [];
  const n = candles.length;
  const closes = candles.map((c) => c.close);
  const ranges = candles.map((c, i) => {
    if (i === 0) return c.high - c.low;
    const prev = candles[i - 1]!.close;
    return Math.max(c.high - c.low, Math.abs(c.high - prev), Math.abs(c.low - prev));
  });

  // Momentum source: close minus the mean of (Donchian midline, SMA of close).
  const delta: number[] = new Array(n).fill(NaN);
  for (let i = lenKC - 1; i < n; i++) {
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = i - lenKC + 1; j <= i; j++) {
      hi = Math.max(hi, candles[j]!.high);
      lo = Math.min(lo, candles[j]!.low);
    }
    const mid = ((hi + lo) / 2 + windowMean(closes, i, lenKC)) / 2;
    delta[i] = closes[i]! - mid;
  }

  const out: SqueezePoint[] = [];
  let prevVal = 0;
  const start = Math.max(len - 1, 2 * lenKC - 2);
  for (let i = start; i < n; i++) {
    const basis = windowMean(closes, i, len);
    const dev = multKC * windowStdev(closes, i, len);
    const upperBB = basis + dev;
    const lowerBB = basis - dev;

    const ma = windowMean(closes, i, lenKC);
    const rangeMa = windowMean(ranges, i, lenKC);
    const upperKC = ma + rangeMa * multKC;
    const lowerKC = ma - rangeMa * multKC;

    const sqzOn = lowerBB > lowerKC && upperBB < upperKC;
    const sqzOff = lowerBB < lowerKC && upperBB > upperKC;

    const value = linregLast(delta, i, lenKC);
    const tone: SqueezeTone =
      value > 0
        ? value > prevVal
          ? "upRising"
          : "upFalling"
        : value < prevVal
          ? "downFalling"
          : "downRising";
    prevVal = value;

    out.push({
      time: candles[i]!.time,
      value,
      tone,
      squeeze: sqzOn ? "on" : sqzOff ? "off" : "none",
    });
  }
  return out;
}

// ── DMI + ADX (Wilder) ───────────────────────────────────────

export interface DmiAdxResult {
  plusDI: IndicatorPoint[];
  minusDI: IndicatorPoint[];
  adx: IndicatorPoint[];
}

/**
 * Wilder's moving average, as Pine's `rma`: seeded with the SMA of the first
 * `len` values, then `prev + (x - prev) / len`. NaN until seeded.
 */
function rmaSeries(values: number[], len: number, from: number): number[] {
  const out = new Array<number>(values.length).fill(NaN);
  if (values.length - from < len) return out;
  let sum = 0;
  for (let i = from; i < from + len; i++) sum += values[i]!;
  let prev = sum / len;
  out[from + len - 1] = prev;
  for (let i = from + len; i < values.length; i++) {
    prev = prev + (values[i]! - prev) / len;
    out[i] = prev;
  }
  return out;
}

/**
 * Directional Movement Index and ADX, matching the TradingView script
 * "Directional Movement Index + ADX & Keylevel Support" (Wilder's DMI built on
 * `rma`). The first bar has no previous bar, so every series starts at bar 1.
 */
export function dmiAdx(candles: CandleData[], diLength = 14, adxSmoothing = 14): DmiAdxResult {
  const diLen = validPeriod(diLength);
  const adxLen = validPeriod(adxSmoothing);
  const empty: DmiAdxResult = { plusDI: [], minusDI: [], adx: [] };
  if (diLen == null || adxLen == null || candles.length < 2) return empty;

  const n = candles.length;
  const tr = new Array<number>(n).fill(0);
  const plusDM = new Array<number>(n).fill(0);
  const minusDM = new Array<number>(n).fill(0);
  for (let i = 1; i < n; i++) {
    const c = candles[i]!;
    const prev = candles[i - 1]!;
    const up = c.high - prev.high;
    const down = prev.low - c.low;
    plusDM[i] = up > down && up > 0 ? up : 0;
    minusDM[i] = down > up && down > 0 ? down : 0;
    tr[i] = Math.max(c.high - c.low, Math.abs(c.high - prev.close), Math.abs(c.low - prev.close));
  }

  const trRma = rmaSeries(tr, diLen, 1);
  const plusRma = rmaSeries(plusDM, diLen, 1);
  const minusRma = rmaSeries(minusDM, diLen, 1);

  const result: DmiAdxResult = { plusDI: [], minusDI: [], adx: [] };
  const dx = new Array<number>(n).fill(NaN);
  // Pine's fixnan: a zero true range carries the previous DI forward.
  let lastPlus = NaN;
  let lastMinus = NaN;
  const firstDI = diLen; // index of the first seeded rma (from = 1)
  for (let i = firstDI; i < n; i++) {
    const t = trRma[i]!;
    if (t > 0) {
      lastPlus = (100 * plusRma[i]!) / t;
      lastMinus = (100 * minusRma[i]!) / t;
    }
    if (!Number.isFinite(lastPlus) || !Number.isFinite(lastMinus)) continue;
    const time = candles[i]!.time;
    result.plusDI.push({ time, value: lastPlus });
    result.minusDI.push({ time, value: lastMinus });
    const sum = lastPlus + lastMinus;
    dx[i] = Math.abs(lastPlus - lastMinus) / (sum === 0 ? 1 : sum);
  }

  const firstDx = dx.findIndex((v) => Number.isFinite(v));
  if (firstDx < 0) return result;
  const adxRma = rmaSeries(dx, adxLen, firstDx);
  for (let i = firstDx; i < n; i++) {
    const v = adxRma[i]!;
    if (Number.isFinite(v)) result.adx.push({ time: candles[i]!.time, value: 100 * v });
  }
  return result;
}

// ── Indicator Registry (for UI) ──────────────────────────────
export type IndicatorType =
  | "SMA"
  | "EMA"
  | "EMA2"
  | "EMA3"
  | "RSI"
  | "MACD"
  | "BOLL"
  | "ATR"
  | "STOCH"
  | "VWAP"
  | "SQZMOM"
  | "DMI";

/** Indicators whose period the user can edit from the indicators menu. */
export const EDITABLE_PERIOD_TYPES: readonly IndicatorType[] = ["SMA", "EMA", "EMA2", "EMA3"];

export type IndicatorPane = "overlay" | "below";

export interface IndicatorConfig {
  type: IndicatorType;
  label: string;
  pane: IndicatorPane;
  defaultParams: Record<string, number>;
  color: string;
}

export const INDICATOR_REGISTRY: IndicatorConfig[] = [
  {
    type: "SMA",
    label: "SMA",
    pane: "overlay",
    defaultParams: { period: 20 },
    color: "#f0b90b",
  },
  {
    type: "EMA",
    label: "EMA",
    pane: "overlay",
    defaultParams: { period: 10 },
    color: "#00bcd4",
  },
  {
    type: "EMA2",
    label: "EMA",
    pane: "overlay",
    defaultParams: { period: 55 },
    color: "#ff9800",
  },
  {
    type: "EMA3",
    label: "EMA",
    pane: "overlay",
    defaultParams: { period: 200 },
    color: "#e377c2",
  },
  {
    type: "RSI",
    label: "Relative Strength Index",
    pane: "below",
    defaultParams: { period: 14 },
    color: "#8884d8",
  },
  {
    type: "MACD",
    label: "MACD",
    pane: "below",
    defaultParams: { fast: 12, slow: 26, signal: 9 },
    color: "#2196f3",
  },
  {
    type: "BOLL",
    label: "Bollinger Bands",
    pane: "overlay",
    defaultParams: { period: 20, stdDev: 2 },
    color: "#26a69a",
  },
  {
    type: "ATR",
    label: "Average True Range",
    pane: "below",
    defaultParams: { period: 14 },
    color: "#ff7043",
  },
  {
    type: "STOCH",
    label: "Stochastic Oscillator",
    pane: "below",
    defaultParams: { kPeriod: 14, dPeriod: 3 },
    color: "#ab47bc",
  },
  {
    type: "VWAP",
    label: "Volume Weighted Avg Price",
    pane: "overlay",
    defaultParams: {},
    color: "#42a5f5",
  },
  {
    type: "SQZMOM",
    label: "Squeeze Momentum (LazyBear)",
    pane: "below",
    // mult is shown for parity with the TradingView inputs; like the original
    // script, the BB width uses multKC (see squeezeMomentum).
    defaultParams: { length: 20, mult: 2, lengthKC: 20, multKC: 1.5 },
    color: "#00e676",
  },
  {
    type: "DMI",
    label: "DMI + ADX & Keylevel",
    pane: "below",
    defaultParams: { diLength: 14, adxSmoothing: 14, keyLevel: 22 },
    color: "#ff9800",
  },
];
