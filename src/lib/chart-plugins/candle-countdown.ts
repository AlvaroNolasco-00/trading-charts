import type {
  IChartApi,
  ISeriesApi,
  ISeriesPrimitive,
  ISeriesPrimitiveAxisView,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from "lightweight-charts";

/**
 * Time left on the current candle, drawn on the price axis right under the
 * live price label (TradingView style).
 *
 * The label sits exactly one label-height below its anchor, so it never
 * overlaps it: lightweight-charts' `alignLabels` only moves labels that
 * overlap, and in the upper half of the pane it would push this one above.
 */
export interface CandleCountdownState {
  /** Price of the label to sit under, or null to hide the countdown. */
  anchorPrice: number | null;
  /** Background of the anchor label, so both read as one block. */
  color: string;
  text: string;
}

class CountdownAxisView implements ISeriesPrimitiveAxisView {
  private _y: number | null = null;
  private readonly _source: CandleCountdownPrimitive;

  constructor(source: CandleCountdownPrimitive) {
    this._source = source;
  }

  update(): void {
    const { anchorPrice, text } = this._source.state;
    const series = this._source.series;
    const chart = this._source.chart;
    if (anchorPrice === null || text === "" || !series || !chart) {
      this._y = null;
      return;
    }
    const anchorY = series.priceToCoordinate(anchorPrice);
    if (anchorY === null) {
      this._y = null;
      return;
    }
    // Axis label height in lightweight-charts 4.x: font size plus 2.5px of
    // padding above and below per 12px of font.
    const fontSize = chart.options().layout.fontSize;
    this._y = anchorY + Math.ceil((fontSize * 17) / 12) + 1;
  }

  coordinate(): number {
    return this._y ?? -1;
  }

  visible(): boolean {
    return this._y !== null;
  }

  tickVisible(): boolean {
    return false;
  }

  text(): string {
    return this._source.state.text;
  }

  textColor(): string {
    return "#ffffff";
  }

  backColor(): string {
    return this._source.state.color;
  }
}

export class CandleCountdownPrimitive implements ISeriesPrimitive<Time> {
  state: CandleCountdownState = { anchorPrice: null, color: "transparent", text: "" };
  chart: IChartApi | null = null;
  series: ISeriesApi<SeriesType> | null = null;

  private _requestUpdate: (() => void) | null = null;
  private readonly _views: CountdownAxisView[] = [new CountdownAxisView(this)];

  attached({ chart, series, requestUpdate }: SeriesAttachedParameter<Time>): void {
    this.chart = chart;
    this.series = series;
    this._requestUpdate = requestUpdate;
  }

  detached(): void {
    this.chart = null;
    this.series = null;
    this._requestUpdate = null;
  }

  /** Merge a partial update; repaints only when something changed. */
  setState(next: Partial<CandleCountdownState>): void {
    const merged = { ...this.state, ...next };
    if (
      merged.anchorPrice === this.state.anchorPrice &&
      merged.color === this.state.color &&
      merged.text === this.state.text
    ) {
      return;
    }
    this.state = merged;
    this._requestUpdate?.();
  }

  updateAllViews(): void {
    for (const view of this._views) view.update();
  }

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this._views;
  }
}
