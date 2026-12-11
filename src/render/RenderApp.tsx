import {
  type CandlestickData,
  ColorType,
  createChart,
  CrosshairMode,
  type HistogramData,
  type IChartApi,
  type ISeriesApi,
  type ISeriesPrimitive,
  LineStyle,
  type Time,
} from "lightweight-charts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { composeChartScreenshot, HEADER_HEIGHT } from "../lib/chart-screenshot.ts";
import { attachPlugins } from "../pages/trading/chartPlugins.ts";
import { CHART_COLORS, type Timeframe } from "../pages/trading/constants.ts";
import { paneLayout, useIndicators, type IndicatorSeriesMap } from "../pages/trading/useIndicators.ts";
import type { Band, RenderCalibration, RenderCandle, RenderOutput, RenderSpec } from "./types.ts";

interface Job {
  id: number;
  spec: RenderSpec;
  resolve: (out: RenderOutput) => void;
  reject: (err: Error) => void;
}

/**
 * Headless render page. Waits for `window.__ocRender(spec)` calls and renders
 * one chart per call (remounted by key, so every render starts clean).
 */
export function RenderApp() {
  const [job, setJob] = useState<Job | null>(null);
  const pending = useRef<Job | null>(null);

  useEffect(() => {
    let seq = 0;
    window.__ocRender = (spec) =>
      new Promise<RenderOutput>((resolve, reject) => {
        // One chart at a time: a newer call supersedes an unfinished one.
        pending.current?.reject(new Error("superseded by a newer render"));
        const next: Job = {
          id: ++seq,
          spec,
          resolve: (out) => {
            if (pending.current === next) pending.current = null;
            resolve(out);
          },
          reject: (err) => {
            if (pending.current === next) pending.current = null;
            reject(err);
          },
        };
        pending.current = next;
        setJob(next);
      });
    window.__ocReady = true;
    return () => {
      delete window.__ocRender;
      window.__ocReady = false;
    };
  }, []);

  if (!job) return null;
  return <RenderChart key={job.id} job={job} />;
}

/** Map a bar length to the closest terminal timeframe (for plugin context only). */
function pluginTimeframe(intervalSec: number): Timeframe {
  if (intervalSec >= 7 * 86_400) return "1w";
  if (intervalSec >= 86_400) return "1d";
  if (intervalSec >= 4 * 3600) return "4h";
  if (intervalSec >= 3600) return "1h";
  if (intervalSec >= 1800) return "30m";
  if (intervalSec >= 900) return "15m";
  if (intervalSec >= 300) return "5m";
  return "1m";
}

function nextFrame(): Promise<void> {
  return new Promise((r) => requestAnimationFrame(() => r()));
}

function RenderChart({ job }: { job: Job }) {
  const { spec } = job;
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volumeRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const isDark = spec.theme !== "light";
  const colors = isDark ? CHART_COLORS.dark : CHART_COLORS.light;
  const chartHeight = Math.max(100, spec.height - HEADER_HEIGHT);

  const { chartData, volumeData, shift } = useMemo(() => {
    const shift = displayShift(spec.candles, spec.intervalSec);
    const chartData: CandlestickData<Time>[] = spec.candles.map((c) => ({
      time: shift(c.time) as Time,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
    }));
    const volumeData: HistogramData<Time>[] = spec.candles.map((c) => ({
      time: shift(c.time) as Time,
      value: c.volume,
      color: c.close >= c.open ? colors.volumeUp : colors.volumeDown,
    }));
    return { chartData, volumeData, shift };
  }, [spec.candles, spec.intervalSec, colors.volumeUp, colors.volumeDown]);

  // Layout effect: the chart must exist before useIndicators' effect runs.
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const intraday = spec.intervalSec < 86_400;
    const chart = createChart(el, {
      width: spec.width,
      height: chartHeight,
      layout: {
        background: { type: ColorType.Solid, color: colors.background },
        textColor: colors.text,
        fontFamily: "'JetBrains Mono', 'SF Mono', 'Fira Code', 'Cascadia Code', monospace",
        fontSize: 12,
      },
      grid: {
        vertLines: { color: colors.grid, style: LineStyle.Dotted },
        horzLines: { color: colors.grid, style: LineStyle.Dotted },
      },
      crosshair: {
        mode: CrosshairMode.Hidden,
        vertLine: { visible: false, labelVisible: false },
        horzLine: { visible: false, labelVisible: false },
      },
      rightPriceScale: {
        borderColor: colors.grid,
        autoScale: true,
        alignLabels: true,
        borderVisible: true,
        entireTextOnly: false,
        ticksVisible: true,
        minimumWidth: 80,
      },
      timeScale: {
        borderColor: colors.grid,
        timeVisible: intraday,
        secondsVisible: false,
        rightOffset: spec.rightOffset ?? 6,
        minBarSpacing: 0.5,
        borderVisible: true,
      },
      watermark: { visible: false },
      handleScroll: false,
      handleScale: false,
    });
    chartRef.current = chart;

    const decimals = Math.max(0, Math.min(10, Math.round(spec.priceDecimals)));
    const candles = chart.addCandlestickSeries({
      upColor: colors.up,
      downColor: colors.down,
      borderUpColor: colors.up,
      borderDownColor: colors.down,
      wickUpColor: colors.up,
      wickDownColor: colors.down,
      priceFormat: { type: "price", precision: decimals, minMove: 10 ** -decimals },
      lastValueVisible: true,
      priceLineVisible: true,
      priceLineStyle: LineStyle.Dotted,
    });
    candleRef.current = candles;

    // Hidden: the trading reads don't use it. It stays as data for the volume
    // profile when the spec brings no fixed profile source.
    const volume = chart.addHistogramSeries({
      priceFormat: { type: "volume" },
      priceScaleId: "volume",
      lastValueVisible: false,
      priceLineVisible: false,
      visible: false,
    });
    chart.priceScale("volume").applyOptions({ scaleMargins: { top: 0.85, bottom: 0 } });
    volumeRef.current = volume;

    candles.setData(chartData);
    volume.setData(volumeData);

    const plugins: ISeriesPrimitive<Time>[] = [];
    attachPlugins(
      candles,
      spec.plugins,
      {
        isDark,
        timeframe: pluginTimeframe(spec.intervalSec),
        getVolumeSeries: () => volumeRef.current,
        volumeProfileSource: spec.volumeProfile
          ? {
              ...spec.volumeProfile,
              fromTime:
                spec.volumeProfile.fromTime == null ? undefined : shift(spec.volumeProfile.fromTime),
            }
          : null,
      },
      plugins,
    );

    const n = chartData.length;
    const visible = Math.max(1, Math.min(spec.visibleBars, n));
    // from = n - visible exactly: the volume profile takes bars floor(from)..ceil(to).
    chart.timeScale().setVisibleLogicalRange({
      from: n - visible,
      to: n - 1 + (spec.rightOffset ?? 6),
    });

    return () => {
      chartRef.current = null;
      candleRef.current = null;
      volumeRef.current = null;
      chart.remove();
    };
    // The spec never changes for a mounted RenderChart (remounted by key).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const indicatorSeries = useIndicators(chartRef, candleRef, chartData, spec.indicators, isDark, false);

  // Declared after useIndicators, so it runs once the indicator series exist.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      // Two frames: lightweight-charts paints on rAF, primitives on the next one.
      await nextFrame();
      await nextFrame();
      if (cancelled) return;
      try {
        job.resolve(capture(spec, chartRef.current, candleRef.current, indicatorSeries.current, isDark, shift));
      } catch (err) {
        job.reject(err instanceof Error ? err : new Error(String(err)));
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      ref={containerRef}
      data-testid="render-chart"
      style={{ width: spec.width, height: chartHeight }}
    />
  );
}

function capture(
  spec: RenderSpec,
  chart: IChartApi | null,
  candles: ISeriesApi<"Candlestick"> | null,
  indicatorSeries: IndicatorSeriesMap | null,
  isDark: boolean,
  shift: (t: number) => number,
): RenderOutput {
  if (!chart || !candles) throw new Error("chart not ready");
  const canvas = composeChartScreenshot(chart, {
    symbol: spec.title,
    timeframe: spec.timeframe,
    isDark,
    detail: spec.detail,
  });
  const png = canvas.toDataURL("image/png").replace(/^data:image\/png;base64,/, "");

  // Image pixels per CSS pixel (takeScreenshot is in device pixels). The header
  // strip uses the same scale as composeChartScreenshot.
  const dpr = canvas.width / spec.width;
  const headerPx = Math.round(HEADER_HEIGHT * Math.max(1, window.devicePixelRatio || 1));
  // The screenshot can be a pixel shorter than the container; measure it.
  const chartCssHeight = (canvas.height - headerPx) / dpr;
  const ts = chart.timeScale();
  const paneH = chartCssHeight - ts.height();
  const yOf = (frac: number) => headerPx + frac * paneH * dpr;
  const layout = paneLayout(spec.indicators, false);

  const bands: Record<string, Band> = {};
  for (const [id, m] of Object.entries(layout.bands)) {
    if (m) bands[id] = [yOf(m.top), yOf(1 - m.bottom)];
  }

  const n = spec.candles.length;
  const visible = spec.candles.slice(Math.max(0, n - spec.visibleBars));

  // Price calibration from two prices spanning the visible range.
  let lo = Infinity;
  let hi = -Infinity;
  for (const c of visible) {
    lo = Math.min(lo, c.low);
    hi = Math.max(hi, c.high);
  }
  if (!(hi > lo)) hi = lo + 1;
  const yLo = candles.priceToCoordinate(lo);
  const yHi = candles.priceToCoordinate(hi);
  if (yLo == null || yHi == null) throw new Error("price scale not ready");
  const b = ((yHi - yLo) * dpr) / (hi - lo);
  const c = headerPx + yLo * dpr - b * lo;

  // Time calibration: per-bar x, then a least-squares line time = m*x + n.
  const x = visible.map((bar) => {
    const cx = ts.timeToCoordinate(shift(bar.time) as Time);
    return cx == null ? null : cx * dpr;
  });
  const pts: [number, number][] = [];
  x.forEach((xi, i) => {
    if (xi != null) pts.push([xi, visible[i]!.time]);
  });
  const time = fitLine(pts);
  const first = pts[0];
  const last = pts[pts.length - 1];
  const barSpacingPx =
    first && last && pts.length > 1 ? (last[0] - first[0]) / (pts.length - 1) : 0;

  const range = ts.getVisibleLogicalRange();
  const visibleRange = range
    ? { from: Math.max(0, Math.floor(range.from)), to: Math.min(n - 1, Math.ceil(range.to)) }
    : { from: Math.max(0, n - spec.visibleBars), to: n - 1 };

  const calibration: RenderCalibration = {
    imageWidth: canvas.width,
    imageHeight: canvas.height,
    headerPx,
    priceAxisX: (spec.width - chart.priceScale("right").width()) * dpr,
    pricePane: [yOf(layout.candles.top), yOf(1 - layout.candles.bottom)],
    bands,
    price: { b, c },
    scales: valueScales(indicatorSeries, headerPx, dpr),
    time,
    x,
    barSpacingPx,
    visibleRange,
  };
  return { png, calibration };
}

/**
 * lightweight-charts labels the time axis in UTC. Intraday bars are shifted by
 * the local UTC offset so the axis reads local wall time, the same clock as the
 * dates in the trading JSON. Daily and longer bars keep their UTC day. If a DST
 * change would make two bars collide, nothing is shifted. Calibration (x per bar,
 * time line) stays in real unix seconds.
 */
function displayShift(candles: RenderCandle[], intervalSec: number): (t: number) => number {
  const none = (t: number) => t;
  if (intervalSec >= 86_400) return none;
  const local = (t: number) => t - new Date(t * 1000).getTimezoneOffset() * 60;
  for (let i = 1; i < candles.length; i++) {
    if (local(candles[i]!.time) <= local(candles[i - 1]!.time)) return none;
  }
  return local;
}

/**
 * y = b * value + c (image pixels) of the squeeze histogram and the ADX line,
 * from two values on each series' own price scale.
 */
function valueScales(
  series: IndicatorSeriesMap | null,
  headerPx: number,
  dpr: number,
): RenderCalibration["scales"] {
  const out: RenderCalibration["scales"] = {};
  const scaleOf = (key: string, v0: number, v1: number) => {
    const s = series?.get(key);
    const y0 = s?.priceToCoordinate(v0);
    const y1 = s?.priceToCoordinate(v1);
    if (y0 == null || y1 == null || v1 === v0) return undefined;
    const b = ((y1 - y0) * dpr) / (v1 - v0);
    return { b, c: headerPx + y0 * dpr - b * v0 };
  };
  // Squeeze values can be tiny (0.001 on cheap coins): measure with the largest one.
  const hist = series?.get("SQZMOM-hist");
  let amp = 0;
  for (const p of hist?.data() ?? []) {
    if ("value" in p) amp = Math.max(amp, Math.abs(p.value));
  }
  const sq = scaleOf("SQZMOM-hist", 0, amp || 1);
  if (sq) out.SQZMOM = sq;
  const adx = scaleOf("DMI-adx", 0, 50);
  if (adx) out.DMI = adx;
  return out;
}

/** Least squares t = m*x + n over [x, t] points, with the worst x residual. */
function fitLine(pts: [number, number][]): RenderCalibration["time"] {
  if (pts.length < 2) return { m: 0, n: pts[0]?.[1] ?? 0, maxResidualPx: 0 };
  let sx = 0;
  let st = 0;
  let sxx = 0;
  let sxt = 0;
  for (const [x, t] of pts) {
    sx += x;
    st += t;
    sxx += x * x;
    sxt += x * t;
  }
  const k = pts.length;
  const den = k * sxx - sx * sx;
  const m = den === 0 ? 0 : (k * sxt - sx * st) / den;
  const n = (st - m * sx) / k;
  let maxResidualPx = 0;
  if (m !== 0) {
    for (const [x, t] of pts) maxResidualPx = Math.max(maxResidualPx, Math.abs((t - n) / m - x));
  }
  return { m, n, maxResidualPx };
}
