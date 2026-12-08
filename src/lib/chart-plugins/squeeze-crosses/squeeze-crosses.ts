import { CanvasRenderingTarget2D } from "fancy-canvas";
import { ISeriesPrimitivePaneRenderer, ISeriesPrimitivePaneView, Time } from "lightweight-charts";
import { PluginBase } from "../plugin-base";

/**
 * Squeeze-state crosses on the zero line, like the `plot.style_cross` marks of
 * LazyBear's SQZMOM_LB. Attach to the squeeze histogram series so the zero line
 * uses its price scale. A point with no color (transparent) is skipped.
 */

export interface CrossPoint {
  time: Time;
  color: string | null;
}

interface PixelCross {
  x: number;
  color: string;
}

class CrossesRenderer implements ISeriesPrimitivePaneRenderer {
  constructor(
    private readonly _crosses: PixelCross[],
    private readonly _y: number | null,
    private readonly _halfSize: number,
  ) {}

  draw(target: CanvasRenderingTarget2D) {
    const y0 = this._y;
    if (y0 == null || this._crosses.length === 0) return;
    target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hr, verticalPixelRatio: vr }) => {
      const arm = Math.max(2, Math.round(this._halfSize * hr));
      const thick = Math.max(1, Math.round(hr));
      const y = Math.round(y0 * vr);
      for (const c of this._crosses) {
        const x = Math.round(c.x * hr);
        ctx.fillStyle = c.color;
        ctx.fillRect(x - arm, y - Math.floor(thick / 2), arm * 2 + 1, thick);
        ctx.fillRect(x - Math.floor(thick / 2), y - arm, thick, arm * 2 + 1);
      }
    });
  }
}

export class SqueezeCrosses extends PluginBase {
  private readonly _paneViews: ISeriesPrimitivePaneView[];

  constructor(
    private readonly _points: CrossPoint[],
    private readonly _halfSize = 3,
  ) {
    super();
    this._paneViews = [{ renderer: () => this._renderer() }];
  }

  paneViews() {
    return this._paneViews;
  }

  updateAllViews() {
    // Coordinates are read when the renderer is built, on every paint.
  }

  private _renderer(): CrossesRenderer {
    const timeScale = this.chart.timeScale();
    const width = timeScale.width();
    const crosses: PixelCross[] = [];
    for (const p of this._points) {
      if (!p.color) continue;
      const x = timeScale.timeToCoordinate(p.time);
      if (x == null || x < -10 || x > width + 10) continue;
      crosses.push({ x, color: p.color });
    }
    return new CrossesRenderer(crosses, this.series.priceToCoordinate(0), this._halfSize);
  }
}
