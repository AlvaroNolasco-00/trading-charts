import { expect, test } from "@playwright/test";
import type { RenderOutput, RenderSpec } from "../src/render/types.ts";

/**
 * Headless render page (render.html) used by server/render-service.ts:
 * synthetic candles in, PNG and a consistent pixel calibration out.
 */

function spec(n: number, visible: number): RenderSpec {
  const t0 = Date.UTC(2026, 0, 1) / 1000;
  return {
    title: "TEST:SYN/USDT",
    timeframe: "4h",
    intervalSec: 14_400,
    detail: "synthetic",
    candles: Array.from({ length: n }, (_, i) => {
      const mid = 100 + 10 * Math.sin(i / 15) + i * 0.05;
      return { time: t0 + i * 14_400, open: mid - 0.5, high: mid + 1, low: mid - 1, close: mid + 0.5, volume: 10 + (i % 7) };
    }),
    visibleBars: visible,
    rightOffset: 6,
    indicators: ["EMA", "EMA2", "SQZMOM", "DMI"],
    plugins: ["volume-profile"],
    width: 1200,
    height: 800,
    theme: "dark",
    priceDecimals: 2,
  };
}

test("render.html draws a chart and returns PNG + calibration", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/render.html");
  await page.waitForFunction(() => window.__ocReady === true);

  const s = spec(400, 300);
  const out: RenderOutput = await page.evaluate((sp) => window.__ocRender!(sp), s);
  const dpr = await page.evaluate(() => window.devicePixelRatio);

  const png = Buffer.from(out.png, "base64");
  expect(png.subarray(1, 4).toString()).toBe("PNG");
  expect(png.length).toBeGreaterThan(10_000);

  const c = out.calibration;
  expect(c.imageWidth).toBe(1200 * dpr);
  expect(c.headerPx).toBe(Math.round(28 * dpr));
  expect(c.visibleRange).toEqual({ from: 100, to: 399 });
  expect(c.x).toHaveLength(300);
  const xs = c.x.filter((v): v is number => v != null);
  expect(xs).toHaveLength(300);
  for (let i = 1; i < xs.length; i++) expect(xs[i]!).toBeGreaterThan(xs[i - 1]!);
  expect(xs[xs.length - 1]!).toBeLessThan(c.priceAxisX);
  // Fixed 4h bars without gaps: the time line is exact.
  expect(c.time.maxResidualPx).toBeLessThan(0.5);
  // Higher price, smaller y, inside the price pane.
  expect(c.price.b).toBeLessThan(0);
  const yMid = c.price.b * 105 + c.price.c;
  expect(yMid).toBeGreaterThan(c.pricePane[0]);
  expect(yMid).toBeLessThan(c.pricePane[1]);
  expect(c.bands.SQZMOM![0]).toBeGreaterThan(c.pricePane[1]);

  // A second call renders a fresh chart.
  const again: RenderOutput = await page.evaluate((sp) => window.__ocRender!(sp), spec(200, 100));
  expect(again.calibration.visibleRange).toEqual({ from: 100, to: 199 });
});
