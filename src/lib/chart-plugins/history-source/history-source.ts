import type { CanvasRenderingTarget2D } from "fancy-canvas";
import type { ISeriesPrimitivePaneRenderer, ISeriesPrimitivePaneView, Time } from "lightweight-charts";
import { PluginBase } from "../plugin-base.ts";

export interface HistorySourceBoundary {
  /** Time of the first bar that belongs to the charted instrument, seconds. */
  time: number;
  /** Instrument the bars before it were borrowed from. */
  label: string;
}

/**
 * Where bars borrowed from another instrument end, or null when there are none.
 * Bars may be unsorted or repeated: scroll-back pages overlap the live window.
 */
export function findHistorySourceBoundary(
  bars: readonly { time: number; source?: string }[],
): HistorySourceBoundary | null {
  let label: string | undefined;
  let time = Number.POSITIVE_INFINITY;
  for (const bar of bars) {
    if (bar.source) label = bar.source;
    else if (bar.time < time) time = bar.time;
  }
  return label && Number.isFinite(time) ? { time, label } : null;
}

const FONT_PX = 11;
const LABEL_GAP = 6;
const LABEL_BOTTOM = 10;

/** Dashed vertical line where borrowed history ends, labelled with its source. */
export class HistorySourceMarker extends PluginBase {
  private readonly views: ISeriesPrimitivePaneView[];

  constructor(boundary: HistorySourceBoundary, color: string) {
    super();
    const renderer: ISeriesPrimitivePaneRenderer = {
      draw: (target) => this.draw(target, boundary, color),
    };
    this.views = [{ renderer: () => renderer }];
  }

  paneViews(): readonly ISeriesPrimitivePaneView[] {
    return this.views;
  }

  private draw(target: CanvasRenderingTarget2D, boundary: HistorySourceBoundary, color: string): void {
    const timeScale = this.chart.timeScale();
    const center = timeScale.timeToCoordinate(boundary.time as Time);
    if (center === null) return;
    // On the edge between the two bars rather than through the first one.
    const x = center - timeScale.options().barSpacing / 2;

    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      if (x < 0 || x > mediaSize.width) return;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, mediaSize.height);
      ctx.stroke();
      ctx.font = `${FONT_PX}px sans-serif`;
      ctx.textAlign = "right";
      ctx.textBaseline = "bottom";
      ctx.fillText(`\u2190 ${boundary.label} data`, x - LABEL_GAP, mediaSize.height - LABEL_BOTTOM);
      ctx.restore();
    });
  }
}
