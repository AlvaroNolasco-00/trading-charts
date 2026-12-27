import { CanvasRenderingTarget2D } from "fancy-canvas";
import {
  CandlestickData,
  HistogramData,
  ISeriesApi,
  ISeriesPrimitivePaneRenderer,
  ISeriesPrimitivePaneView,
  SeriesPrimitivePaneViewZOrder,
  Time,
  WhitespaceData,
} from "lightweight-charts";
import { PluginBase } from "../plugin-base";

/**
 * Visible Range Volume Profile (VRVP).
 *
 * Builds a horizontal volume-by-price histogram from the bars currently in
 * view, and rebuilds it whenever the visible range changes (zoom, scroll) or
 * new data arrives. Volume is read from the chart's volume histogram series,
 * matched to candles by time.
 *
 * Each bar's volume is spread evenly across the price rows its high–low range
 * touches, tracked as up (close >= open) and down volume. This is the standard
 * approximation when intrabar trade data is not available.
 *
 * Volumes of two instruments are not comparable, so when older bars are borrowed
 * from another one (see Candle.source) each instrument gets its own profile,
 * with its own scale, POC and value area, on its side of the boundary.
 */

export interface VolumeProfileOptions {
  /** Number of price rows the visible price range is split into. */
  rows: number;
  /** Fraction of the pane width the widest row takes (0–1). */
  widthRatio: number;
  /** Fraction of total volume that forms the value area. */
  valueAreaPercent: number;
  /** "total": one bar per row in the up colors. "updown": split by direction. */
  volumeMode: "total" | "updown";
  upColor: string;
  downColor: string;
  upValueAreaColor: string;
  downValueAreaColor: string;
  pocColor: string;
  pocWidth: number;
  /** Fill behind the profile's price range. */
  boxColor: string;
  /**
   * Fixed input instead of the visible range: e.g. intrabar bars of the last N
   * chart bars, with the price range of those chart bars (render service).
   */
  fixedSource?: FixedProfileSource | null;
  /**
   * Open time (unix seconds) of the first bar that belongs to the charted
   * instrument, when the bars before it were borrowed from another one.
   */
  sourceBoundary?: number | null;
}

export interface FixedProfileSource {
  bars: ProfileBar[];
  min: number;
  max: number;
  /** Open time (unix seconds) of the first chart bar of the window: the box starts there. */
  fromTime?: number;
}

const DEFAULT_OPTIONS: VolumeProfileOptions = {
  rows: 400,
  widthRatio: 0.2,
  valueAreaPercent: 0.4,
  volumeMode: "total",
  upColor: "rgba(104, 158, 247, 0.16)",
  downColor: "rgba(239, 83, 80, 0.27)",
  upValueAreaColor: "rgba(104, 158, 247, 0.6)",
  downValueAreaColor: "rgba(239, 83, 80, 0.7)",
  pocColor: "rgb(84, 185, 209)",
  pocWidth: 2,
  boxColor: "rgba(255, 235, 59, 0.09)",
};

export interface ProfileBar {
  high: number;
  low: number;
  open: number;
  close: number;
  volume: number;
}

export interface ProfileRow {
  priceLow: number;
  priceHigh: number;
  up: number;
  down: number;
}

export interface VolumeProfile {
  rows: ProfileRow[];
  pocIndex: number;
  /** Inclusive row-index range of the value area. */
  valueAreaLow: number;
  valueAreaHigh: number;
}

/**
 * Pure profile computation, exported for tests.
 *
 * `range` fixes the price range (e.g. the high/low of the chart bars of the
 * window while `bars` are finer intrabar bars); each bar is then clipped to it.
 * Without it the range is the bars' own high/low.
 */
export function computeVolumeProfile(
  bars: readonly ProfileBar[],
  rowCount: number,
  valueAreaPercent: number,
  range?: { min: number; max: number },
): VolumeProfile | null {
  if (bars.length === 0 || rowCount < 1) return null;
  let min = Infinity;
  let max = -Infinity;
  if (range) {
    min = range.min;
    max = range.max;
  } else {
    for (const b of bars) {
      if (b.low < min) min = b.low;
      if (b.high > max) max = b.high;
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max) || max < min) return null;
  if (max === min) max = min + Math.max(Math.abs(min) * 1e-6, 1e-9);

  const step = (max - min) / rowCount;
  const rows: ProfileRow[] = Array.from({ length: rowCount }, (_, i) => ({
    priceLow: min + i * step,
    priceHigh: min + (i + 1) * step,
    up: 0,
    down: 0,
  }));

  for (const b0 of bars) {
    if (!(b0.volume > 0)) continue;
    const isUp = b0.close >= b0.open;
    // Clip to the range (a no-op when the range comes from the bars themselves).
    const b = { high: Math.min(b0.high, max), low: Math.max(b0.low, min), volume: b0.volume };
    if (b.high < b.low) continue;
    const span = b.high - b.low;
    const first = Math.min(rowCount - 1, Math.max(0, Math.floor((b.low - min) / step)));
    const last = Math.min(rowCount - 1, Math.max(0, Math.floor((b.high - min) / step)));
    if (span <= 0 || first === last) {
      const row = rows[first]!;
      if (isUp) row.up += b.volume;
      else row.down += b.volume;
      continue;
    }
    // Weight each row by how much of the bar's range overlaps it.
    for (let i = first; i <= last; i++) {
      const row = rows[i]!;
      const overlap = Math.min(b.high, row.priceHigh) - Math.max(b.low, row.priceLow);
      if (overlap <= 0) continue;
      const share = (b.volume * overlap) / span;
      if (isUp) row.up += share;
      else row.down += share;
    }
  }

  let pocIndex = 0;
  let total = 0;
  for (let i = 0; i < rowCount; i++) {
    const v = rows[i]!.up + rows[i]!.down;
    total += v;
    if (v > rows[pocIndex]!.up + rows[pocIndex]!.down) pocIndex = i;
  }

  // Value area: expand from the POC towards the larger neighbour until the
  // target share of volume is covered.
  let lo = pocIndex;
  let hi = pocIndex;
  let covered = rows[pocIndex]!.up + rows[pocIndex]!.down;
  const target = total * valueAreaPercent;
  while (covered < target && (lo > 0 || hi < rowCount - 1)) {
    const below = lo > 0 ? rows[lo - 1]!.up + rows[lo - 1]!.down : -1;
    const above = hi < rowCount - 1 ? rows[hi + 1]!.up + rows[hi + 1]!.down : -1;
    if (above >= below) {
      hi++;
      covered += above;
    } else {
      lo--;
      covered += below;
    }
  }

  return { rows, pocIndex, valueAreaLow: lo, valueAreaHigh: hi };
}

interface RenderRow {
  yTop: number;
  yBottom: number;
  upWidth: number;
  downWidth: number;
  inValueArea: boolean;
}

/** Which side of the source boundary a profile covers; "all" when there is no boundary. */
type ProfileSide = "all" | "borrowed" | "native";

interface ProfileSection {
  side: ProfileSide;
  profile: VolumeProfile;
}

interface RenderSection {
  rows: RenderRow[];
  pocY: number | null;
  /** Edge the rows grow leftwards from; null = right edge of the pane. */
  right: number | null;
  /** Extent of the profile, for the background box (left: anchor x, 0 = pane edge). */
  box: { top: number; bottom: number; left: number } | null;
}

/** Widest row as a share of its own section, so a narrow section keeps its candles readable. */
const MAX_SECTION_RATIO = 0.5;

class VolumeProfileRenderer implements ISeriesPrimitivePaneRenderer {
  constructor(
    private readonly _sections: RenderSection[],
    private readonly _options: VolumeProfileOptions,
  ) {}

  draw() {}

  drawBackground(target: CanvasRenderingTarget2D) {
    for (const section of this._sections) this._drawSection(target, section);
  }

  private _drawSection(target: CanvasRenderingTarget2D, section: RenderSection) {
    const { rows, pocY, box } = section;
    const options = this._options;
    if (rows.length === 0) return;
    // Bitmap space: with hundreds of rows each one is only a few device pixels,
    // so edges must be snapped to avoid banding between translucent rects.
    target.useBitmapCoordinateSpace((scope) => {
      const { context: ctx, bitmapSize, horizontalPixelRatio: hr, verticalPixelRatio: vr } = scope;
      const right = section.right == null ? bitmapSize.width : Math.round(section.right * hr);
      if (box) {
        const top = Math.round(box.top * vr);
        const left = Math.max(0, Math.round(box.left * hr));
        ctx.fillStyle = options.boxColor;
        ctx.fillRect(left, top, right - left, Math.round(box.bottom * vr) - top);
      }
      for (const r of rows) {
        const top = Math.round(r.yTop * vr);
        const full = Math.round(r.yBottom * vr) - top;
        const h = Math.max(1, full > 4 ? full - 1 : full);
        const upWidth = Math.round(r.upWidth * hr);
        const downWidth = Math.round(r.downWidth * hr);
        ctx.fillStyle = r.inValueArea ? options.upValueAreaColor : options.upColor;
        ctx.fillRect(right - upWidth, top, upWidth, h);
        ctx.fillStyle = r.inValueArea ? options.downValueAreaColor : options.downColor;
        ctx.fillRect(right - upWidth - downWidth, top, downWidth, h);
      }
      if (pocY != null) {
        // From the profile's anchor (like the box), or the pane edge for the visible range.
        const left = box ? Math.max(0, Math.round(box.left * hr)) : 0;
        const thickness = Math.max(1, Math.round(options.pocWidth * vr));
        ctx.fillStyle = options.pocColor;
        ctx.fillRect(left, Math.round(pocY * vr - thickness / 2), right - left, thickness);
      }
    });
  }
}

class VolumeProfilePaneView implements ISeriesPrimitivePaneView {
  constructor(private readonly _source: VisibleRangeVolumeProfile) {}

  zOrder(): SeriesPrimitivePaneViewZOrder {
    return "bottom";
  }

  renderer() {
    return new VolumeProfileRenderer(this._source.renderData(), this._source.options);
  }
}

type CandleItem = CandlestickData<Time> | WhitespaceData<Time>;
type VolumeItem = HistogramData<Time> | WhitespaceData<Time>;

export class VisibleRangeVolumeProfile extends PluginBase {
  readonly options: VolumeProfileOptions;
  private readonly _paneViews: VolumeProfilePaneView[];
  private readonly _getVolumeSeries: () => ISeriesApi<"Histogram"> | null;
  private _cacheKey = "";
  private _sections: ProfileSection[] = [];

  constructor(
    getVolumeSeries: () => ISeriesApi<"Histogram"> | null,
    options: Partial<VolumeProfileOptions> = {},
  ) {
    super();
    this._getVolumeSeries = getVolumeSeries;
    this.options = { ...DEFAULT_OPTIONS, ...options };
    this._paneViews = [new VolumeProfilePaneView(this)];
  }

  paneViews() {
    return this._paneViews;
  }

  updateAllViews() {
    // Rendering reads the visible range lazily in renderData().
  }

  protected dataUpdated() {
    this._cacheKey = "";
    this.requestUpdate();
  }

  /** Recompute the profiles for the bars currently in view (cached by range). */
  private _computeSections(): ProfileSection[] {
    const { fixedSource: fixed, rows, valueAreaPercent } = this.options;
    if (fixed) {
      if (this._cacheKey !== "fixed") {
        this._cacheKey = "fixed";
        const profile = computeVolumeProfile(fixed.bars, rows, valueAreaPercent, fixed);
        this._sections = profile ? [{ side: "all", profile }] : [];
      }
      return this._sections;
    }
    const range = this.chart.timeScale().getVisibleLogicalRange();
    if (!range) return [];
    const candles = this.series.data() as readonly CandleItem[];
    if (candles.length === 0) return [];
    const from = Math.max(0, Math.floor(range.from));
    const to = Math.min(candles.length - 1, Math.ceil(range.to));
    if (to < from) return [];

    const last = candles[candles.length - 1] as Partial<CandlestickData<Time>>;
    const volumeSeries = this._getVolumeSeries();
    const volumes = volumeSeries ? (volumeSeries.data() as readonly VolumeItem[]) : [];
    const lastVol = volumes[volumes.length - 1] as Partial<HistogramData<Time>> | undefined;
    const key = `${from}:${to}:${candles.length}:${last.close}:${last.high}:${last.low}:${volumes.length}:${lastVol?.value}`;
    if (key === this._cacheKey) return this._sections;

    const volByTime = new Map<Time, number>();
    for (const v of volumes) {
      if ("value" in v) volByTime.set(v.time, v.value);
    }
    const boundary = this.options.sourceBoundary;
    const barsBySide = new Map<ProfileSide, ProfileBar[]>();
    for (let i = from; i <= to; i++) {
      const c = candles[i];
      if (!c || !("close" in c)) continue;
      const side = boundary == null ? "all" : (c.time as number) < boundary ? "borrowed" : "native";
      const bars = barsBySide.get(side) ?? [];
      bars.push({
        high: c.high,
        low: c.low,
        open: c.open,
        close: c.close,
        volume: volByTime.get(c.time) ?? 0,
      });
      barsBySide.set(side, bars);
    }

    this._cacheKey = key;
    this._sections = [];
    for (const [side, bars] of barsBySide) {
      const profile = computeVolumeProfile(bars, rows, valueAreaPercent);
      if (profile) this._sections.push({ side, profile });
    }
    return this._sections;
  }

  renderData(): RenderSection[] {
    try {
      return this._computeSections().flatMap((section) => this._renderSection(section) ?? []);
    } catch {
      return [];
    }
  }

  /** Left edge of the bar that opens at `time`, or null when it is not on the chart. */
  private _barLeftEdge(time: number): number | null {
    const ts = this.chart.timeScale();
    const x = ts.timeToCoordinate(time as Time);
    return x == null ? null : x - ts.options().barSpacing / 2;
  }

  /** Horizontal extent of a section, or null when it has no room in the pane. */
  private _sectionExtent(side: ProfileSide): { left: number; right: number | null; width: number } | null {
    const paneWidth = this.chart.timeScale().width();
    if (side === "all") {
      const from = this.options.fixedSource?.fromTime;
      const x = from == null ? null : this._barLeftEdge(from);
      return { left: Math.max(0, x ?? 0), right: null, width: paneWidth };
    }
    const boundary = this.options.sourceBoundary;
    const edge = boundary == null ? null : this._barLeftEdge(boundary);
    if (edge == null) return null;
    const x = Math.min(paneWidth, Math.max(0, edge));
    const extent =
      side === "borrowed" ? { left: 0, right: x, width: x } : { left: x, right: null, width: paneWidth - x };
    return extent.width > 0 ? extent : null;
  }

  private _renderSection({ side, profile }: ProfileSection): RenderSection | null {
    const extent = this._sectionExtent(side);
    if (!extent) return null;
    let maxTotal = 0;
    for (const r of profile.rows) maxTotal = Math.max(maxTotal, r.up + r.down);
    if (maxTotal <= 0) return null;
    const { widthRatio, volumeMode } = this.options;
    const fullWidth = this.chart.timeScale().width() * widthRatio;
    const maxWidth = side === "all" ? fullWidth : Math.min(fullWidth, extent.width * MAX_SECTION_RATIO);
    const scale = maxWidth / maxTotal;

    const rows: RenderRow[] = [];
    profile.rows.forEach((r, i) => {
      const yTop = this.series.priceToCoordinate(r.priceHigh);
      const yBottom = this.series.priceToCoordinate(r.priceLow);
      if (yTop == null || yBottom == null) return;
      const total = volumeMode === "total";
      rows.push({
        yTop,
        yBottom,
        upWidth: (total ? r.up + r.down : r.up) * scale,
        downWidth: total ? 0 : r.down * scale,
        inValueArea: i >= profile.valueAreaLow && i <= profile.valueAreaHigh,
      });
    });

    const poc = profile.rows[profile.pocIndex]!;
    const pocY = this.series.priceToCoordinate((poc.priceLow + poc.priceHigh) / 2);
    const top = this.series.priceToCoordinate(profile.rows[profile.rows.length - 1]!.priceHigh);
    const bottom = this.series.priceToCoordinate(profile.rows[0]!.priceLow);
    const box = top != null && bottom != null ? { top, bottom, left: extent.left } : null;
    return { rows, pocY, right: extent.right, box };
  }
}
