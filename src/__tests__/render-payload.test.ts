import { describe, expect, it } from "vitest";
import type { Bar, MarketCandles } from "../../server/data.ts";
import {
  buildData,
  buildRenderSpec,
  chartProfileInput,
  computeSeries,
  DEFAULT_INDICATORS,
  renderRightOffset,
} from "../../server/payload.ts";
import { computeVolumeProfile } from "../lib/chart-plugins/volume-profile/visible-range-volume-profile.ts";
import type { RenderCalibration } from "../render/types.ts";

const H = 3_600_000;
const T0 = Date.UTC(2026, 0, 1);

function market(n: number, lastOpen = true): MarketCandles {
  const bars: Bar[] = Array.from({ length: n }, (_, i) => {
    const mid = 100 + 10 * Math.sin(i / 15) + i * 0.05;
    return { ts: T0 + i * 4 * H, open: mid - 0.5, high: mid + 1, low: mid - 1, close: mid + 0.5, volume: 10 + (i % 7) };
  });
  return {
    exchange: "binance",
    symbol: "BTC/USDT",
    id: "BTCUSDT",
    base: "BTC",
    market: "spot",
    tf: "4h",
    bars,
    session: false,
    removedBySession: 0,
    untilMs: bars[n - 1]!.ts + H,
    lastOpen,
  };
}

describe("computeSeries", () => {
  it("aligns every indicator to the bars", () => {
    const mc = market(400);
    const s = computeSeries(mc);
    expect(s.periods).toEqual({ emaFast: 10, emaSlow: 55 });
    for (const arr of [s.emaFast, s.emaSlow, s.sqz, s.tone, s.state, s.adx, s.diPlus, s.diMinus]) {
      expect(arr).toHaveLength(400);
      expect(arr[399]).not.toBeNull();
    }
    expect(s.emaFast[0]).toBeNull(); // warm-up
    expect(["verde claro", "verde oscuro", "rojo claro", "rojo oscuro"]).toContain(s.tone[399]);
    expect(["compresion", "expansion", "intermedio"]).toContain(s.state[399]);
  });
});

describe("buildData", () => {
  it("returns the visible bars with indicators, last bars and the volume profile", () => {
    const mc = market(400);
    const d = buildData(mc, computeSeries(mc), { visible: 300, until: null, profile: chartProfileInput(mc, 260) });
    expect(d.velas).toHaveLength(300);
    expect(d.velas[0]!.ts).toBe(mc.bars[100]!.ts);
    expect(d.ultima).toMatchObject({ ts: mc.bars[399]!.ts, abierta: true });
    expect(d.ultima_cerrada).toMatchObject({ ts: mc.bars[398]!.ts, abierta: false });
    expect(d.ultima).toHaveProperty("ema10");
    expect(d.ultima).toHaveProperty("ema55");
    expect(d.ultima).not.toHaveProperty("x");
    expect(d.origen).toMatchObject({ motor: "opencharts", tf: "4h", velas_bajadas: 400, fechas: "hora local" });
    const p = d.perfil!;
    expect(p).toMatchObject({ velas: 260, intrabar: "4h", velas_intrabar: 260, filas: 400 });
    expect(p.desde).toBe(d.velas[40]!.fecha);
    expect(p.val!).toBeLessThanOrEqual(p.poc!);
    expect(p.poc!).toBeLessThanOrEqual(p.vah!);
    expect(p.bajo!).toBeLessThanOrEqual(p.val!);
    expect(p.vah!).toBeLessThanOrEqual(p.alto!);
    expect(d.avisos).toEqual([]);
  });

  it("uses the rendered range and x positions when given a calibration", () => {
    const mc = market(400, false);
    const x = Array.from({ length: 300 }, (_, i) => 10 + i * 7.5);
    const calibration = { visibleRange: { from: 100, to: 399 }, x } as unknown as RenderCalibration;
    const d = buildData(mc, computeSeries(mc), { visible: 300, calibration, profile: chartProfileInput(mc, 260) });
    expect(d.velas[0]!.x).toBe(10);
    expect(d.velas[299]!.x).toBe(10 + 299 * 7.5);
    expect(d.ultima).toMatchObject({ abierta: false });
  });

  it("warns on short history", () => {
    const mc = market(60);
    const d = buildData(mc, computeSeries(mc), { visible: 300, profile: chartProfileInput(mc, 260) });
    expect(d.avisos[0]).toMatch(/historia corta|no alcanza/);
  });
});

describe("buildRenderSpec", () => {
  it("sends all bars in seconds with the newest in view", () => {
    const mc = market(400);
    const spec = buildRenderSpec(mc, computeSeries(mc), { visible: 300 });
    expect(spec.candles).toHaveLength(400);
    expect(spec.candles[0]!.time).toBe(T0 / 1000);
    expect(spec.visibleBars).toBe(300);
    expect(spec.indicators).toEqual(DEFAULT_INDICATORS);
    expect(spec.plugins).toEqual(["volume-profile"]);
    expect(spec).toMatchObject({ width: 2460, height: 1425, theme: "dark", intervalSec: 14_400, timeframe: "4h" });
    expect(spec.title).toBe("BINANCE:BTC/USDT");
    expect(spec.detail).toMatch(/EMA10 .*EMA55 .*SQZ .*ADX/);
  });

  it("leaves room on the right so the candles end before the volume profile", () => {
    // Last bar at (visible-1)/(visible-1+offset) of the pane: left of the 22% the profile takes.
    for (const visible of [60, 300, 1000]) {
      const off = renderRightOffset(visible, ["volume-profile"]);
      expect((visible - 1) / (visible - 1 + off)).toBeLessThanOrEqual(0.78);
      expect((visible - 1) / (visible - 1 + off)).toBeGreaterThan(0.77);
    }
    expect(renderRightOffset(300, [])).toBe(9);
    const mc = market(400);
    expect(buildRenderSpec(mc, computeSeries(mc), { visible: 300 }).rightOffset).toBe(
      renderRightOffset(300, ["volume-profile"]),
    );
  });
});

describe("volume profile window", () => {
  it("anchors to the last N bars, whatever is visible", () => {
    const mc = market(400);
    const pi = chartProfileInput(mc, 260);
    expect(pi.chartBars).toBe(260);
    expect(pi.chartFromTs).toBe(mc.bars[140]!.ts);
    expect(pi.min).toBe(Math.min(...mc.bars.slice(140).map((b) => b.low)));
    expect(pi.max).toBe(Math.max(...mc.bars.slice(140).map((b) => b.high)));
    expect(chartProfileInput(mc, 1000).chartBars).toBe(400);
  });

  it("reports the intrabar fallback warning", () => {
    const mc = market(400);
    const profile = { ...chartProfileInput(mc, 260), warning: "perfil con velas 4h (no hubo 15m: x)" };
    const d = buildData(mc, computeSeries(mc), { visible: 300, profile });
    expect(d.avisos).toContain("perfil con velas 4h (no hubo 15m: x)");
  });

  it("clips bars to a fixed price range, as capturar.py perfil_volumen", () => {
    // Range 0..4 in 4 rows. The first bar is clipped to 0..2: half its volume in rows 0 and 1.
    const vp = computeVolumeProfile(
      [
        { open: 1, close: 0, low: -1, high: 2, volume: 30 },
        { open: 3.5, close: 3.5, low: 3.5, high: 3.5, volume: 5 },
        { open: 9, close: 9, low: 8, high: 9, volume: 100 }, // outside: dropped
      ],
      4,
      0.4,
      { min: 0, max: 4 },
    )!;
    expect(vp.rows.map((r) => r.up + r.down)).toEqual([15, 15, 0, 5]);
    expect(vp.pocIndex).toBe(0);
    expect([vp.valueAreaLow, vp.valueAreaHigh]).toEqual([0, 0]);
  });

  it("sends the profile bars to the render page and shows the POC in the header", () => {
    const mc = market(400);
    const spec = buildRenderSpec(mc, computeSeries(mc), { visible: 300, profile: chartProfileInput(mc, 260) });
    expect(spec.volumeProfile!.bars).toHaveLength(260);
    expect(spec.volumeProfile!.bars[0]).not.toHaveProperty("ts");
    expect(spec.detail).toMatch(/POC .* \(260 velas\)/);
  });
});
