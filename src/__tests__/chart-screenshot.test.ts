import { afterEach, describe, expect, it, vi } from "vitest";
import {
  composeChartScreenshot,
  copyCanvasToClipboard,
  screenshotFilename,
} from "../lib/chart-screenshot.ts";

describe("screenshotFilename", () => {
  it("builds symbol_tf_timestamp.png in local time", () => {
    const now = new Date(2026, 11, 8, 9, 5);
    expect(screenshotFilename({ symbol: "BTCUSD", timeframe: "1h", isDark: true, now })).toBe(
      "BTCUSD_1h_20261208-0905.png",
    );
  });

  it("strips characters unsafe for filenames", () => {
    const now = new Date(2026, 0, 1, 0, 0);
    expect(screenshotFilename({ symbol: "EUR/USD", timeframe: "4h", isDark: false, now })).toBe(
      "EURUSD_4h_20260101-0000.png",
    );
  });
});

describe("composeChartScreenshot", () => {
  afterEach(() => vi.restoreAllMocks());

  it("adds a header strip above the chart bitmap", () => {
    const src = document.createElement("canvas");
    src.width = 800;
    src.height = 400;
    const ctx = {
      fillRect: vi.fn(),
      fillText: vi.fn(),
      drawImage: vi.fn(),
      measureText: () => ({ width: 50 }),
    } as unknown as CanvasRenderingContext2D;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx);
    vi.stubGlobal("devicePixelRatio", 1);

    const chart = { takeScreenshot: () => src } as never;
    const out = composeChartScreenshot(chart, { symbol: "BTCUSD", timeframe: "1h", isDark: true });

    expect(out.width).toBe(800);
    expect(out.height).toBe(428);
    expect(ctx.drawImage).toHaveBeenCalledWith(src, 0, 28);
  });
});

describe("copyCanvasToClipboard", () => {
  it("returns false when ClipboardItem is unavailable", async () => {
    vi.stubGlobal("ClipboardItem", undefined);
    expect(await copyCanvasToClipboard(document.createElement("canvas"))).toBe(false);
    vi.unstubAllGlobals();
  });
});
