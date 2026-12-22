import { describe, expect, it } from "vitest";
import {
  computeVolumeProfile,
  VisibleRangeVolumeProfile,
} from "../lib/chart-plugins/volume-profile/visible-range-volume-profile.ts";

describe("computeVolumeProfile", () => {
  it("returns null with no bars", () => {
    expect(computeVolumeProfile([], 10, 0.7)).toBeNull();
  });

  it("conserves total volume and splits up/down by candle direction", () => {
    const profile = computeVolumeProfile(
      [
        { open: 100, close: 110, low: 100, high: 110, volume: 50 },
        { open: 110, close: 100, low: 100, high: 110, volume: 30 },
      ],
      5,
      0.7,
    )!;
    const up = profile.rows.reduce((s, r) => s + r.up, 0);
    const down = profile.rows.reduce((s, r) => s + r.down, 0);
    expect(up).toBeCloseTo(50);
    expect(down).toBeCloseTo(30);
  });

  it("puts the POC where volume concentrates and the value area around it", () => {
    const profile = computeVolumeProfile(
      [
        { open: 100, close: 101, low: 100, high: 101, volume: 1 },
        { open: 150, close: 151, low: 150, high: 151, volume: 1000 },
        { open: 199, close: 200, low: 199, high: 200, volume: 1 },
      ],
      10,
      0.7,
    )!;
    const poc = profile.rows[profile.pocIndex]!;
    expect(poc.priceLow).toBeLessThanOrEqual(150);
    expect(poc.priceHigh).toBeGreaterThanOrEqual(151);
    expect(profile.valueAreaLow).toBeLessThanOrEqual(profile.pocIndex);
    expect(profile.valueAreaHigh).toBeGreaterThanOrEqual(profile.pocIndex);
  });

  it("handles a flat range without dividing by zero", () => {
    const profile = computeVolumeProfile(
      [{ open: 5, close: 5, low: 5, high: 5, volume: 10 }],
      4,
      0.7,
    )!;
    const total = profile.rows.reduce((s, r) => s + r.up + r.down, 0);
    expect(total).toBeCloseTo(10);
  });
});

describe("VisibleRangeVolumeProfile with borrowed history", () => {
  // Ten bars, 100 px each: six borrowed with little volume, then four native
  // ones that trade 200 times as much at other prices.
  const candles = Array.from({ length: 10 }, (_, i) => {
    const low = i < 6 ? 100 : 200;
    return { time: i + 1, open: low, high: low + 10, low, close: low + 10 };
  });
  const volumes = candles.map((c, i) => ({ time: c.time, value: i < 6 ? 10 : 2000 }));

  function render(sourceBoundary: number | null, visible = { from: 0, to: 9 }) {
    const barX = (time: number) => (time - 1 - visible.from) * 100 + 50;
    const timeScale = {
      getVisibleLogicalRange: () => visible,
      width: () => 1000,
      timeToCoordinate: barX,
      options: () => ({ barSpacing: 100 }),
    };
    const series = {
      data: () => candles,
      priceToCoordinate: (price: number) => 1000 - price,
      subscribeDataChanged: () => {},
    };
    const plugin = new VisibleRangeVolumeProfile(() => ({ data: () => volumes }) as never, {
      rows: 20,
      sourceBoundary,
    });
    plugin.attached({
      chart: { timeScale: () => timeScale },
      series,
      requestUpdate: () => {},
    } as never);
    return plugin.renderData();
  }
  const widest = (section: ReturnType<typeof render>[number]) =>
    Math.max(...section.rows.map((r) => r.upWidth + r.downWidth));

  it("draws one profile per source, each at full scale on its side", () => {
    const [borrowed, native, ...rest] = render(7);
    expect(rest).toEqual([]);
    expect(borrowed!.right).toBe(600);
    expect(borrowed!.box).toEqual({ left: 0, top: 890, bottom: 900 });
    expect(widest(borrowed!)).toBeCloseTo(200);
    expect(native!.right).toBeNull();
    expect(native!.box).toEqual({ left: 600, top: 790, bottom: 800 });
    expect(widest(native!)).toBeCloseTo(200);
  });

  it("keeps a narrow section's rows within half of it", () => {
    const [, native] = render(7, { from: -3, to: 6 });
    expect(native!.box!.left).toBe(900);
    expect(widest(native!)).toBeCloseTo(50);
  });

  it("draws only the source in view", () => {
    const sections = render(7, { from: 6, to: 9 });
    expect(sections).toHaveLength(1);
    expect(sections[0]!.box!.left).toBe(0);
  });

  it("draws a single profile across the pane without a boundary", () => {
    const sections = render(null);
    expect(sections).toHaveLength(1);
    expect(sections[0]!.right).toBeNull();
    expect(sections[0]!.box).toEqual({ left: 0, top: 790, bottom: 900 });
  });
});
