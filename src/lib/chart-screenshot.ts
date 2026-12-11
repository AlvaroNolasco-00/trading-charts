import type { IChartApi } from "lightweight-charts";

export interface ScreenshotMeta {
  symbol: string;
  timeframe: string;
  isDark: boolean;
  /** Injectable for tests. */
  now?: Date;
  /** Optional extra header text after the time (e.g. last OHLC, indicator values). */
  detail?: string;
}

export const HEADER_HEIGHT = 28;

const pad = (n: number) => String(n).padStart(2, "0");

/** `yyyyMMdd-HHmm` in local time. */
function stamp(d: Date): string {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

export function screenshotFilename(meta: ScreenshotMeta): string {
  const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, "");
  return `${safe(meta.symbol)}_${safe(meta.timeframe)}_${stamp(meta.now ?? new Date())}.png`;
}

/**
 * Grab the chart (candles, volume, indicators, series primitives such as
 * drawings and volume profile) and add a header strip with symbol, timeframe
 * and capture time. DOM overlays outside the chart canvas are not included.
 */
export function composeChartScreenshot(chart: IChartApi, meta: ScreenshotMeta): HTMLCanvasElement {
  const src = chart.takeScreenshot();
  // takeScreenshot returns a bitmap sized in device pixels; scale the header to match.
  const scale = Math.max(1, window.devicePixelRatio || 1);
  const headerPx = Math.round(HEADER_HEIGHT * scale);

  const out = document.createElement("canvas");
  out.width = src.width;
  out.height = src.height + headerPx;
  const ctx = out.getContext("2d");
  if (!ctx) return src;

  ctx.fillStyle = meta.isDark ? "#0b0e14" : "#ffffff";
  ctx.fillRect(0, 0, out.width, out.height);

  const fg = meta.isDark ? "#e5e7eb" : "#111827";
  const muted = meta.isDark ? "#9ca3af" : "#6b7280";
  const when = (meta.now ?? new Date()).toLocaleString();
  const fontPx = Math.round(12 * scale);
  const gap = Math.round(10 * scale);
  ctx.textBaseline = "middle";

  ctx.font = `600 ${fontPx}px system-ui, sans-serif`;
  ctx.fillStyle = fg;
  const title = `${meta.symbol} · ${meta.timeframe}`;
  ctx.fillText(title, gap, headerPx / 2);

  ctx.font = `${fontPx}px system-ui, sans-serif`;
  ctx.fillStyle = muted;
  const whenX = gap * 2 + ctx.measureText(title).width;
  ctx.fillText(when, whenX, headerPx / 2);
  if (meta.detail) {
    ctx.fillStyle = fg;
    ctx.fillText(meta.detail, whenX + gap * 2 + ctx.measureText(when).width, headerPx / 2);
    ctx.fillStyle = muted;
  }
  ctx.textAlign = "right";
  ctx.fillText("OpenCharts", out.width - gap, headerPx / 2);
  ctx.textAlign = "left";

  ctx.drawImage(src, 0, headerPx);
  return out;
}

function toBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
}

/** Save the canvas as a PNG file. Resolves false if encoding failed. */
export async function downloadCanvas(canvas: HTMLCanvasElement, filename: string): Promise<boolean> {
  const blob = await toBlob(canvas);
  if (!blob) return false;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

/** Copy the canvas to the clipboard as a PNG. Resolves false when unsupported or denied. */
export async function copyCanvasToClipboard(canvas: HTMLCanvasElement): Promise<boolean> {
  if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) return false;
  const blob = await toBlob(canvas);
  if (!blob) return false;
  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    return true;
  } catch {
    return false;
  }
}
