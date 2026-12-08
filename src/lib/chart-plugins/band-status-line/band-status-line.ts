import { CanvasRenderingTarget2D } from "fancy-canvas";
import {
  ISeriesPrimitivePaneRenderer,
  ISeriesPrimitivePaneView,
  MouseEventParams,
  SeriesAttachedParameter,
  Time,
} from "lightweight-charts";
import { PluginBase } from "../plugin-base";

/**
 * TradingView-style status line for an indicator band: the indicator name, its
 * inputs and the value of each plot, drawn at the top-left of the band. Values
 * follow the crosshair and fall back to the latest point.
 *
 * Detach it before removing its series: it holds a crosshair subscription.
 */

export interface StatusValue {
  /** Fixed color, or one that depends on the bar (e.g. histogram tone). */
  color: string | ((time: Time | undefined) => string);
  /** Value at a bar time; `undefined` time means the latest value. */
  valueAt(time: Time | undefined): number | undefined;
}

export interface BandStatusLineOptions {
  title: string;
  textColor: string;
  /** Top of the band as a fraction of the pane height (its scale margin). */
  bandTop: number;
  /** Line index, for bands shared by several indicators. */
  row?: number;
  values: StatusValue[];
}

class StatusRenderer implements ISeriesPrimitivePaneRenderer {
  constructor(
    private readonly _options: BandStatusLineOptions,
    private readonly _time: Time | undefined,
  ) {}

  draw(target: CanvasRenderingTarget2D) {
    const { title, textColor, bandTop, row = 0, values } = this._options;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const y = mediaSize.height * bandTop + 8 + row * 16;
      let x = 8;
      ctx.save();
      ctx.font = "11px -apple-system, BlinkMacSystemFont, sans-serif";
      ctx.textBaseline = "middle";
      const write = (text: string, color: string) => {
        ctx.fillStyle = color;
        ctx.fillText(text, x, y);
        x += ctx.measureText(text).width + 8;
      };
      write(title, textColor);
      for (const v of values) {
        const time = v.valueAt(this._time) !== undefined ? this._time : undefined;
        const value = v.valueAt(time);
        const color = typeof v.color === "function" ? v.color(time) : v.color;
        if (value !== undefined) write(value.toFixed(2), color);
      }
      ctx.restore();
    });
  }
}

export class BandStatusLine extends PluginBase {
  private _time: Time | undefined;
  private readonly _paneViews: ISeriesPrimitivePaneView[];

  constructor(private readonly _options: BandStatusLineOptions) {
    super();
    this._paneViews = [{ renderer: () => new StatusRenderer(this._options, this._time) }];
  }

  public attached(param: SeriesAttachedParameter<Time>) {
    super.attached(param);
    this.chart.subscribeCrosshairMove(this._onCrosshair);
  }

  public detached() {
    this.chart.unsubscribeCrosshairMove(this._onCrosshair);
    super.detached();
  }

  paneViews() {
    return this._paneViews;
  }

  updateAllViews() {
    // The renderer reads current state when it is created.
  }

  private _onCrosshair = (param: MouseEventParams<Time>) => {
    this._time = param.time;
    this.requestUpdate();
  };
}
