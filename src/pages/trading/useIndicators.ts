import { useEffect, useRef } from "react";
import type {
  IChartApi,
  ISeriesApi,
  ISeriesPrimitive,
  CandlestickData,
  Time,
} from "lightweight-charts";
import { LineStyle } from "lightweight-charts";
import {
  sma,
  ema,
  rsi,
  macd,
  bollingerBands,
  atr,
  stochastic,
  vwap,
  squeezeMomentum,
  dmiAdx,
  INDICATOR_REGISTRY,
  type SqueezeState,
  type SqueezeTone,
  type IndicatorType,
} from "../../lib/indicators.ts";
import { BandStatusLine } from "../../lib/chart-plugins/band-status-line/band-status-line.ts";
import { SqueezeCrosses } from "../../lib/chart-plugins/squeeze-crosses/squeeze-crosses.ts";
import { useIndicatorPeriods } from "../../lib/indicator-periods.ts";
import { toIndicatorCandles } from "./utils.ts";
import { CHART_COLORS } from "./constants.ts";

const SQUEEZE_TONE_COLORS: Record<SqueezeTone, string> = {
  upRising: "#67ad5b",
  upFalling: "#2f5d28",
  downFalling: "#df484c",
  downRising: "#752326",
};

interface Margins {
  top: number;
  bottom: number;
}

/**
 * Band slots under the candles, top to bottom. Indicators listed in one slot
 * share it, each on its own price scale, drawn in the listed order (so the
 * DMI lines sit over the squeeze histogram).
 */
const BAND_SLOTS: readonly (readonly IndicatorType[])[] = [["SQZMOM", "DMI"]];
/** Draw order inside shared slots: later entries paint on top. */
const BAND_DRAW_ORDER: readonly IndicatorType[] = BAND_SLOTS.flat();
const VOLUME_HEIGHT = 0.16;
const BAND_GAP = 0.02;

/**
 * Vertical layout of the main pane, as lightweight-charts scale margins.
 *
 * lightweight-charts 4 has no separate panes, so every series shares one
 * canvas and each price scale is given a horizontal slice of it. From the
 * bottom up: volume (when shown), one band per active band indicator, then the
 * candles. Whatever is hidden gives its space back to the candles.
 */
export function paneLayout(
  bands: readonly IndicatorType[],
  showVolume: boolean,
): { candles: Margins; bands: Partial<Record<IndicatorType, Margins>> } {
  const active = BAND_SLOTS.map((slot) => slot.filter((b) => bands.includes(b))).filter(
    (slot) => slot.length > 0,
  );
  const bandHeight = active.length > 1 ? 0.13 : 0.21;
  let floor = showVolume ? VOLUME_HEIGHT : 0.02;
  const out: Partial<Record<IndicatorType, Margins>> = {};
  // Lowest slot first: iterate bottom-up so the first listed sits on top.
  for (const slot of [...active].reverse()) {
    for (const id of slot) out[id] = { top: 1 - floor - bandHeight, bottom: floor };
    floor += bandHeight + BAND_GAP;
  }
  const candlesBottom =
    active.length > 0 ? floor + 0.01 : showVolume ? 0.18 : 0.04;
  return { candles: { top: 0.06, bottom: candlesBottom }, bands: out };
}

const DMI_STYLE = {
  showPlusDI: false,
  showMinusDI: false,
  plusColor: "#26a69a",
  minusColor: "#ef5350",
  adxWidth: 2 as const,
  keyColor: "#f19d38",
};

/** Cross colors per squeeze state; null hides it (no squeeze is transparent). */
const SQUEEZE_CROSS_COLORS: Record<SqueezeState, string | null> = {
  none: null,
  on: "#fcec60",
  off: "#9c9c9c",
};

/** Indicator series by key ("SQZMOM-hist", "DMI-adx", …), as the hook created them. */
export type IndicatorSeriesMap = Map<string, ISeriesApi<"Line"> | ISeriesApi<"Histogram">>;

export function useIndicators(
  chartRef: React.RefObject<IChartApi | null>,
  candleSeriesRef: React.RefObject<ISeriesApi<"Candlestick"> | null>,
  chartData: CandlestickData<Time>[],
  activeIndicators: IndicatorType[],
  isDark: boolean,
  showVolume = true,
): React.RefObject<IndicatorSeriesMap> {
  const indicatorSeriesRef = useRef<IndicatorSeriesMap>(new Map());
  const primitivesRef = useRef<
    { series: ISeriesApi<"Line" | "Histogram">; primitive: ISeriesPrimitive<Time> }[]
  >([]);
  const colors = isDark ? CHART_COLORS.dark : CHART_COLORS.light;
  const periods = useIndicatorPeriods();

  useEffect(() => {
    if (!chartRef.current || !candleSeriesRef.current || chartData.length === 0) return;

    const chart = chartRef.current;
    const indCandles = toIndicatorCandles(chartData);

    // Primitives first: they hold chart subscriptions that removeSeries keeps.
    for (const { series, primitive } of primitivesRef.current) {
      try {
        series.detachPrimitive(primitive);
      } catch {
        /* chart already disposed */
      }
    }
    primitivesRef.current = [];

    // Remove old indicator series
    for (const [_key, series] of indicatorSeriesRef.current) {
      try {
        chart.removeSeries(series);
      } catch {
        /* already removed */
      }
    }
    indicatorSeriesRef.current.clear();

    const layout = paneLayout(activeIndicators, showVolume);
    // Band indicators go last, in draw order, so shared slots stack correctly.
    const drawOrder = [
      ...activeIndicators.filter((t) => !BAND_DRAW_ORDER.includes(t)),
      ...BAND_DRAW_ORDER.filter((t) => activeIndicators.includes(t)),
    ];
    for (const type of drawOrder) {
      const config = INDICATOR_REGISTRY.find((r) => r.type === type);
      if (!config) continue;

      switch (type) {
        case "SMA": {
          const data = sma(indCandles, periods[type] ?? config.defaultParams.period!);
          const s = chart.addLineSeries({
            color: config.color,
            lineWidth: 1,
            priceScaleId: "right",
          });
          s.setData(data.map((p) => ({ time: p.time as Time, value: p.value })));
          indicatorSeriesRef.current.set("SMA", s);
          break;
        }
        case "EMA":
        case "EMA2":
        case "EMA3": {
          const data = ema(indCandles, periods[type] ?? config.defaultParams.period!);
          const s = chart.addLineSeries({
            color: config.color,
            lineWidth: 1,
            priceScaleId: "right",
          });
          s.setData(data.map((p) => ({ time: p.time as Time, value: p.value })));
          indicatorSeriesRef.current.set(type, s);
          break;
        }
        case "RSI": {
          const data = rsi(indCandles, config.defaultParams.period);
          const s = chart.addLineSeries({ color: config.color, lineWidth: 1, priceScaleId: "rsi" });
          s.setData(data.map((p) => ({ time: p.time as Time, value: p.value })));
          indicatorSeriesRef.current.set("RSI", s);
          const refHigh = chart.addLineSeries({
            color: "#555",
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            priceScaleId: "rsi",
          });
          refHigh.setData(data.map((p) => ({ time: p.time as Time, value: 70 })));
          indicatorSeriesRef.current.set("RSI-70", refHigh);
          const refLow = chart.addLineSeries({
            color: "#555",
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            priceScaleId: "rsi",
          });
          refLow.setData(data.map((p) => ({ time: p.time as Time, value: 30 })));
          indicatorSeriesRef.current.set("RSI-30", refLow);
          break;
        }
        case "MACD": {
          const data = macd(
            indCandles,
            config.defaultParams.fast,
            config.defaultParams.slow,
            config.defaultParams.signal,
          );
          const mLine = chart.addLineSeries({
            color: "#2196f3",
            lineWidth: 1,
            priceScaleId: "macd",
          });
          mLine.setData(data.macd.map((p) => ({ time: p.time as Time, value: p.value })));
          indicatorSeriesRef.current.set("MACD-line", mLine);
          const sLine = chart.addLineSeries({
            color: "#ff9800",
            lineWidth: 1,
            priceScaleId: "macd",
          });
          sLine.setData(data.signal.map((p) => ({ time: p.time as Time, value: p.value })));
          indicatorSeriesRef.current.set("MACD-signal", sLine);
          const histo = chart.addHistogramSeries({ priceScaleId: "macd" });
          histo.setData(
            data.histogram.map((p) => ({
              time: p.time as Time,
              value: p.value,
              color: p.value >= 0 ? colors.up + "99" : colors.down + "99",
            })),
          );
          indicatorSeriesRef.current.set("MACD-hist", histo);
          break;
        }
        case "BOLL": {
          const data = bollingerBands(
            indCandles,
            config.defaultParams.period,
            config.defaultParams.stdDev,
          );
          const upper = chart.addLineSeries({
            color: config.color + "80",
            lineWidth: 1,
            priceScaleId: "right",
          });
          upper.setData(data.upper.map((p) => ({ time: p.time as Time, value: p.value })));
          indicatorSeriesRef.current.set("BOLL-upper", upper);
          const mid = chart.addLineSeries({
            color: config.color,
            lineWidth: 1,
            priceScaleId: "right",
          });
          mid.setData(data.middle.map((p) => ({ time: p.time as Time, value: p.value })));
          indicatorSeriesRef.current.set("BOLL-mid", mid);
          const lower = chart.addLineSeries({
            color: config.color + "80",
            lineWidth: 1,
            priceScaleId: "right",
          });
          lower.setData(data.lower.map((p) => ({ time: p.time as Time, value: p.value })));
          indicatorSeriesRef.current.set("BOLL-lower", lower);
          break;
        }
        case "ATR": {
          const data = atr(indCandles, config.defaultParams.period);
          const s = chart.addLineSeries({ color: config.color, lineWidth: 1, priceScaleId: "atr" });
          s.setData(data.map((p) => ({ time: p.time as Time, value: p.value })));
          indicatorSeriesRef.current.set("ATR", s);
          break;
        }
        case "STOCH": {
          const data = stochastic(
            indCandles,
            config.defaultParams.kPeriod,
            config.defaultParams.dPeriod,
          );
          const kLine = chart.addLineSeries({
            color: "#ab47bc",
            lineWidth: 1,
            priceScaleId: "stoch",
          });
          kLine.setData(data.k.map((p) => ({ time: p.time as Time, value: p.value })));
          indicatorSeriesRef.current.set("STOCH-K", kLine);
          const dLine = chart.addLineSeries({
            color: "#ff7043",
            lineWidth: 1,
            priceScaleId: "stoch",
          });
          dLine.setData(data.d.map((p) => ({ time: p.time as Time, value: p.value })));
          indicatorSeriesRef.current.set("STOCH-D", dLine);
          break;
        }
        case "SQZMOM": {
          const data = squeezeMomentum(
            indCandles,
            config.defaultParams.length,
            config.defaultParams.lengthKC,
            config.defaultParams.multKC,
          );
          const histo = chart.addHistogramSeries({
            priceScaleId: "sqzmom",
            priceLineVisible: false,
            lastValueVisible: true,
          });
          histo.setData(
            data.map((p) => ({
              time: p.time as Time,
              value: p.value,
              color: SQUEEZE_TONE_COLORS[p.tone],
            })),
          );
          indicatorSeriesRef.current.set("SQZMOM-hist", histo);
          const crosses = new SqueezeCrosses(
            data.map((p) => ({ time: p.time as Time, color: SQUEEZE_CROSS_COLORS[p.squeeze] })),
          );
          histo.attachPrimitive(crosses);
          primitivesRef.current.push({ series: histo, primitive: crosses });

          const { length, mult, lengthKC, multKC } = config.defaultParams;
          const valueByTime = new Map(data.map((p) => [p.time as Time, p]));
          const status = new BandStatusLine({
            title: `SQZMOM_LB ${length} ${mult} ${lengthKC} ${multKC}`,
            textColor: isDark ? "#9598a1" : "#555a66",
            bandTop: layout.bands.SQZMOM!.top,
            row: 0,
            values: [
              {
                color: (t) => {
                  const p = t === undefined ? data.at(-1) : valueByTime.get(t);
                  return p ? SQUEEZE_TONE_COLORS[p.tone] : "#9598a1";
                },
                valueAt: (t) => (t === undefined ? data.at(-1) : valueByTime.get(t))?.value,
              },
            ],
          });
          histo.attachPrimitive(status);
          primitivesRef.current.push({ series: histo, primitive: status });
          chart.priceScale("sqzmom").applyOptions({
            scaleMargins: layout.bands.SQZMOM,
          });
          break;
        }
        case "DMI": {
          const { diLength, adxSmoothing, keyLevel } = config.defaultParams;
          const data = dmiAdx(indCandles, diLength, adxSmoothing);
          const line = (color: string, width: 1 | 2, labelled: boolean) =>
            chart.addLineSeries({
              color,
              lineWidth: width,
              priceScaleId: "dmi",
              priceLineVisible: false,
              lastValueVisible: labelled,
            });
          const toLine = (pts: { time: number; value: number }[]) =>
            pts.map((p) => ({ time: p.time as Time, value: p.value }));

          if (DMI_STYLE.showPlusDI) {
            const plus = line(DMI_STYLE.plusColor, 1, true);
            plus.setData(toLine(data.plusDI));
            indicatorSeriesRef.current.set("DMI-plus", plus);
          }
          if (DMI_STYLE.showMinusDI) {
            const minus = line(DMI_STYLE.minusColor, 1, true);
            minus.setData(toLine(data.minusDI));
            indicatorSeriesRef.current.set("DMI-minus", minus);
          }
          const adxColor = isDark ? "#ffffff" : "#131722";
          const adx = line(adxColor, DMI_STYLE.adxWidth, true);
          adx.setData(toLine(data.adx));
          indicatorSeriesRef.current.set("DMI-adx", adx);
          const key = line(DMI_STYLE.keyColor, 1, true);
          key.applyOptions({ crosshairMarkerVisible: false });
          key.setData(data.plusDI.map((p) => ({ time: p.time as Time, value: keyLevel! })));
          indicatorSeriesRef.current.set("DMI-key", key);
          chart.priceScale("dmi").applyOptions({ scaleMargins: layout.bands.DMI });

          const adxByTime = new Map(data.adx.map((p) => [p.time as Time, p.value]));
          const status = new BandStatusLine({
            title: `DMI/ADX/KEYLEVEL ${adxSmoothing} ${diLength} ${keyLevel}`,
            textColor: isDark ? "#9598a1" : "#555a66",
            bandTop: layout.bands.DMI!.top,
            // Second row when it shares the band with the squeeze status line.
            row: activeIndicators.includes("SQZMOM") ? 1 : 0,
            values: [
              {
                color: adxColor,
                valueAt: (t) => (t === undefined ? data.adx.at(-1)?.value : adxByTime.get(t)),
              },
              { color: DMI_STYLE.keyColor, valueAt: () => keyLevel },
            ],
          });
          adx.attachPrimitive(status);
          primitivesRef.current.push({ series: adx, primitive: status });
          break;
        }
        case "VWAP": {
          const data = vwap(indCandles);
          const s = chart.addLineSeries({
            color: config.color,
            lineWidth: 2,
            lineStyle: LineStyle.Dashed,
            priceScaleId: "right",
          });
          s.setData(data.map((p) => ({ time: p.time as Time, value: p.value })));
          indicatorSeriesRef.current.set("VWAP", s);
          break;
        }
      }
    }

    // Make room for the squeeze band and volume, or give the space back.
    try {
      chart.priceScale("right").applyOptions({
        scaleMargins: layout.candles,
      });
    } catch {
      /* chart disposed mid-update */
    }
    // chartRef/candleSeriesRef are stable refs; colors derived from isDark dep.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIndicators, chartData, isDark, periods, showVolume]);

  return indicatorSeriesRef;
}
