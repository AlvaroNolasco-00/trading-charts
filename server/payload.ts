import { computeVolumeProfile } from "../src/lib/chart-plugins/volume-profile/visible-range-volume-profile.ts";
import {
  type CandleData,
  dmiAdx,
  ema,
  INDICATOR_REGISTRY,
  type IndicatorType,
  type SqueezeState,
  type SqueezeTone,
  squeezeMomentum,
} from "../src/lib/indicators.ts";
import type { RenderCalibration, RenderSpec } from "../src/render/types.ts";
import type { Bar, MarketCandles } from "./data.ts";
import { formatDate, priceDecimals, tfSeconds } from "./market.ts";

/**
 * Pure builders for the render service responses. Indicator numbers come from
 * the same functions the chart draws with (src/lib/indicators.ts and the
 * volume-profile plugin), so the JSON and the image never disagree.
 *
 * Field names are Spanish on purpose: the consumer is the trading project,
 * whose JSON (capturar.py) uses these names.
 */

export const DEFAULT_INDICATORS: IndicatorType[] = ["EMA", "EMA2", "SQZMOM", "DMI"];
export const DEFAULT_PLUGINS = ["volume-profile"];
/** Same as the volume-profile plugin defaults (DEFAULT_OPTIONS). */
const VP_ROWS = 400;
const VP_AREA = 0.4;
/** Pane width the widest profile row takes (plugin widthRatio), plus a gap before it. */
const VP_RESERVED = 0.2 + 0.02;

/**
 * Empty bars after the last one. With the volume profile on, enough of them to
 * keep the candles left of the profile, which is drawn from the right edge.
 */
export function renderRightOffset(visible: number, plugins: readonly string[]): number {
  if (!plugins.includes("volume-profile")) return Math.max(4, Math.round(visible * 0.03));
  return Math.ceil((Math.max(1, visible - 1) * VP_RESERVED) / (1 - VP_RESERVED));
}

const TONE: Record<SqueezeTone, string> = {
  upRising: "verde claro",
  upFalling: "verde oscuro",
  downFalling: "rojo claro",
  downRising: "rojo oscuro",
};
const STATE: Record<SqueezeState, string> = { on: "compresion", off: "expansion", none: "intermedio" };

function param(type: IndicatorType, key: string): number {
  const v = INDICATOR_REGISTRY.find((r) => r.type === type)?.defaultParams[key];
  if (v == null) throw new Error(`no default ${key} for ${type}`);
  return v;
}

const round = (v: number | null | undefined, d: number): number | null =>
  v == null || !Number.isFinite(v) ? null : Number(v.toFixed(d));

/** Indicator series aligned by bar index (null where not yet defined). */
export interface Series {
  emaFast: (number | null)[];
  emaSlow: (number | null)[];
  sqz: (number | null)[];
  tone: (string | null)[];
  state: (string | null)[];
  adx: (number | null)[];
  diPlus: (number | null)[];
  diMinus: (number | null)[];
  periods: { emaFast: number; emaSlow: number };
}

function align<T extends { time: number }, V>(n: number, idx: Map<number, number>, pts: T[], get: (p: T) => V): (V | null)[] {
  const out = new Array<V | null>(n).fill(null);
  for (const p of pts) {
    const i = idx.get(p.time);
    if (i != null) out[i] = get(p);
  }
  return out;
}

export function computeSeries(mc: MarketCandles): Series {
  const candles: CandleData[] = mc.bars.map((b) => ({
    time: b.ts / 1000,
    open: b.open,
    high: b.high,
    low: b.low,
    close: b.close,
    volume: b.volume,
  }));
  const n = candles.length;
  const idx = new Map(candles.map((c, i) => [c.time, i]));
  const fast = param("EMA", "period");
  const slow = param("EMA2", "period");
  const sq = squeezeMomentum(candles, param("SQZMOM", "length"), param("SQZMOM", "lengthKC"), param("SQZMOM", "multKC"));
  const dmi = dmiAdx(candles, param("DMI", "diLength"), param("DMI", "adxSmoothing"));
  return {
    emaFast: align(n, idx, ema(candles, fast), (p) => p.value),
    emaSlow: align(n, idx, ema(candles, slow), (p) => p.value),
    sqz: align(n, idx, sq, (p) => p.value),
    tone: align(n, idx, sq, (p) => TONE[p.tone]),
    state: align(n, idx, sq, (p) => STATE[p.squeeze]),
    adx: align(n, idx, dmi.adx, (p) => p.value),
    diPlus: align(n, idx, dmi.plusDI, (p) => p.value),
    diMinus: align(n, idx, dmi.minusDI, (p) => p.value),
    periods: { emaFast: fast, emaSlow: slow },
  };
}

/** Volume profile input: bars whose volume is profiled, within the price range of the window. */
export interface ProfileInput {
  /** Chart bars in the window (the last N). */
  chartBars: number;
  chartFromTs: number;
  chartToTs: number;
  /** Bars that carry the volume: the chart bars, or finer intrabar bars. */
  bars: Bar[];
  /** Timeframe of `bars`. */
  tf: string;
  /** Price range: low and high of the chart bars of the window. */
  min: number;
  max: number;
  warning?: string;
}

/** Profile of the last `nBars` chart bars, using the chart bars themselves. */
export function chartProfileInput(mc: MarketCandles, nBars: number): ProfileInput {
  const n = mc.bars.length;
  const win = mc.bars.slice(n - Math.max(1, Math.min(nBars, n)));
  let min = Infinity;
  let max = -Infinity;
  for (const b of win) {
    min = Math.min(min, b.low);
    max = Math.max(max, b.high);
  }
  return {
    chartBars: win.length,
    chartFromTs: win[0]!.ts,
    chartToTs: win[win.length - 1]!.ts,
    bars: win,
    tf: mc.tf,
    min,
    max,
  };
}

export interface DataOptions {
  /** Visible bars requested. */
  visible: number;
  /** "hasta" as requested (echoed back). */
  until?: string | null;
  /** From a render: bars in view, and their x in the image. */
  calibration?: RenderCalibration;
  /** Volume profile input (fetchProfile / chartProfileInput). */
  profile: ProfileInput;
  now?: Date;
}

/** The numbers: origin, visible bars with indicators, last bars, volume profile, warnings. */
export function buildData(mc: MarketCandles, series: Series, opts: DataOptions) {
  const n = mc.bars.length;
  const utcDates = tfSeconds(mc.tf) >= 86_400;
  const date = (ts: number) => formatDate(ts, utcDates);
  const nd = priceDecimals(mc.bars[n - 1]!.close);
  // Indicators go out with spare precision: the trading repo finds extremes and
  // threshold crossings on them, and 2 decimals create ties and flip edge cases.
  const sd = Math.max(2, nd) + 3;
  const id = 6;
  const fastKey = `ema${series.periods.emaFast}`;
  const slowKey = `ema${series.periods.emaSlow}`;

  const range = opts.calibration?.visibleRange ?? { from: Math.max(0, n - opts.visible), to: n - 1 };
  // calibration.x covers the newest `visible` bars of the spec.
  const xBase = n - (opts.calibration?.x.length ?? 0);
  const xOf = (i: number) => {
    const x = opts.calibration?.x[i - xBase];
    return x == null ? undefined : Number(x.toFixed(1));
  };

  const bar = (i: number) => {
    const b = mc.bars[i]!;
    return {
      fecha: date(b.ts),
      ts: b.ts,
      ...(opts.calibration ? { x: xOf(i) ?? null } : {}),
      o: round(b.open, nd),
      h: round(b.high, nd),
      l: round(b.low, nd),
      c: round(b.close, nd),
      v: round(b.volume, 4),
      [fastKey]: round(series.emaFast[i], nd),
      [slowKey]: round(series.emaSlow[i], nd),
      sqz: round(series.sqz[i], sd),
      sqz_color: series.tone[i],
      sqz_puntos: series.state[i],
      adx: round(series.adx[i], id),
      di_mas: round(series.diPlus[i], id),
      di_menos: round(series.diMinus[i], id),
      abierta: mc.lastOpen && i === n - 1,
    };
  };

  const visibleBars = [];
  for (let i = range.from; i <= range.to; i++) visibleBars.push(bar(i));

  const pi = opts.profile;
  const vp = computeVolumeProfile(pi.bars, VP_ROWS, VP_AREA, pi);
  const perfil = vp && {
    velas: pi.chartBars,
    desde: date(pi.chartFromTs),
    hasta: date(pi.chartToTs),
    intrabar: pi.tf,
    velas_intrabar: pi.bars.length,
    filas: VP_ROWS,
    alto_fila: round((pi.max - pi.min) / VP_ROWS, nd + 2),
    area_pct: VP_AREA * 100,
    bajo: round(pi.min, nd),
    alto: round(pi.max, nd),
    poc: round(profilePoc(vp), nd),
    val: round(vp.rows[vp.valueAreaLow]!.priceLow, nd),
    vah: round(vp.rows[vp.valueAreaHigh]!.priceHigh, nd),
    /** Volume of each row, lowest price first (bajo + i * alto_fila): HVN/LVN in the trading repo. */
    volumenes: vp.rows.map((r) => round(r.up + r.down, 4)),
  };

  const avisos: string[] = [];
  if (pi.warning) avisos.push(pi.warning);
  if (n < series.periods.emaSlow + 20) {
    avisos.push(`solo ${n} velas ${mc.tf}: no alcanza para la EMA${series.periods.emaSlow}`);
  } else if (n < opts.visible + 100) {
    avisos.push(`historia corta: ${n} velas ${mc.tf} desde ${date(mc.bars[0]!.ts).slice(0, 10)}; EMA, Squeeze y ADX pueden no estar estabilizados`);
  }

  const lastClosed = mc.lastOpen ? n - 2 : n - 1;
  return {
    origen: {
      motor: "opencharts",
      exchange: mc.exchange,
      simbolo: mc.symbol,
      id: mc.id,
      mercado: mc.market,
      tf: mc.tf,
      generado: formatDate((opts.now ?? new Date()).getTime(), false),
      hasta: opts.until ?? null,
      fechas: utcDates ? "día UTC del exchange" : "hora local",
      zona_horaria: Intl.DateTimeFormat().resolvedOptions().timeZone,
      velas_bajadas: n,
      primera_vela: date(mc.bars[0]!.ts),
      ultima_vela: date(mc.bars[n - 1]!.ts),
      ultima_abierta: mc.lastOpen,
      sesion: mc.session ? "sin mercado cerrado (vie 17:00–dom 18:00 y 17:00–18:00 de Nueva York)" : "24h",
      velas_quitadas_sesion: mc.removedBySession,
    },
    config: {
      ema: [series.periods.emaFast, series.periods.emaSlow],
      squeeze: { length: param("SQZMOM", "length"), lengthKC: param("SQZMOM", "lengthKC"), multKC: param("SQZMOM", "multKC") },
      dmi: { diLength: param("DMI", "diLength"), adxSmoothing: param("DMI", "adxSmoothing"), keyLevel: param("DMI", "keyLevel") },
      perfil: { filas: VP_ROWS, area: VP_AREA, velas: pi.chartBars, intrabar: pi.tf },
    },
    velas: visibleBars,
    ultima: bar(n - 1),
    ultima_cerrada: lastClosed >= 0 ? bar(lastClosed) : null,
    perfil,
    avisos,
  };
}

export type DataPayload = ReturnType<typeof buildData>;

function profilePoc(vp: NonNullable<ReturnType<typeof computeVolumeProfile>>): number {
  const r = vp.rows[vp.pocIndex]!;
  return (r.priceLow + r.priceHigh) / 2;
}

export interface SpecOptions {
  visible: number;
  width?: number;
  height?: number;
  theme?: "dark" | "light";
  indicators?: IndicatorType[];
  plugins?: string[];
  profile?: ProfileInput;
}

const fmt = (v: number | null | undefined, d: number) => (v == null || !Number.isFinite(v) ? "—" : v.toFixed(d));

/** What the render page draws: all bars (warm-up included), newest `visible` in view. */
export function buildRenderSpec(mc: MarketCandles, series: Series, opts: SpecOptions): RenderSpec {
  const n = mc.bars.length;
  const last = mc.bars[n - 1]!;
  const nd = priceDecimals(last.close);
  const detail: string[] = [
    `O ${fmt(last.open, nd)}  H ${fmt(last.high, nd)}  L ${fmt(last.low, nd)}  C ${fmt(last.close, nd)}${mc.lastOpen ? " (abierta)" : ""}`,
    `EMA${series.periods.emaFast} ${fmt(series.emaFast[n - 1], nd)}`,
    `EMA${series.periods.emaSlow} ${fmt(series.emaSlow[n - 1], nd)}`,
    `SQZ ${fmt(series.sqz[n - 1], Math.max(2, nd))}`,
    `ADX ${fmt(series.adx[n - 1], 2)}`,
  ];
  const pi = opts.profile;
  const vp = pi && computeVolumeProfile(pi.bars, VP_ROWS, VP_AREA, pi);
  if (vp) detail.push(`POC ${fmt(profilePoc(vp), nd)} (${pi.chartBars} velas)`);
  const visible = Math.min(opts.visible, n);
  const plugins = opts.plugins ?? DEFAULT_PLUGINS;
  return {
    title: `${mc.exchange.toUpperCase()}:${mc.symbol}${mc.market === "futuros" ? " (perp)" : ""}`,
    timeframe: mc.tf,
    intervalSec: tfSeconds(mc.tf),
    detail: detail.join("  ·  "),
    candles: mc.bars.map((b) => ({
      time: Math.floor(b.ts / 1000),
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      volume: b.volume,
    })),
    visibleBars: visible,
    rightOffset: renderRightOffset(visible, plugins),
    indicators: opts.indicators ?? DEFAULT_INDICATORS,
    plugins,
    volumeProfile: pi && {
      bars: pi.bars.map((b) => ({ open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume })),
      min: pi.min,
      max: pi.max,
      fromTime: Math.floor(pi.chartFromTs / 1000),
    },
    width: opts.width ?? 2460,
    height: opts.height ?? 1425,
    theme: opts.theme ?? "dark",
    priceDecimals: nd,
  };
}
