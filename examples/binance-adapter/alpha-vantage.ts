import type { Candle } from "../../src/services/schemas.ts";

/**
 * Weekly stock history from Alpha Vantage, for hosts that cannot ship the files
 * of `pnpm run fetch:history`. It needs the visitor's own free key, and allows
 * browser requests. Daily history that far back is a paid feature there.
 */

export const ALPHA_VANTAGE_SIGNUP_URL = "https://www.alphavantage.co/support/#api-key";

export type AlphaVantageWeek = Record<
  "1. open" | "2. high" | "3. low" | "4. close" | "5. adjusted close" | "6. volume",
  string
>;

export function alphaVantageUrl(symbol: string, key: string): string {
  const params = new URLSearchParams({ function: "TIME_SERIES_WEEKLY_ADJUSTED", symbol, apikey: key });
  return `https://www.alphavantage.co/query?${params.toString()}`;
}

/**
 * Split-adjusted bars, oldest first, dated by the week's last trading day.
 *
 * Prices arrive as traded, next to a close adjusted for splits and dividends.
 * A split is a jump in the ratio between the two; a dividend only nudges it.
 * Dividends are left in, as the perpetual's own prices do not adjust for them.
 */
export function parseAlphaVantageWeekly(series: Record<string, AlphaVantageWeek>): Candle[] {
  const days = Object.keys(series).sort().reverse();
  const ratio = (w: AlphaVantageWeek) => Number(w["5. adjusted close"]) / Number(w["4. close"]);
  const candles: Candle[] = [];
  let factor = 1;
  for (const [i, day] of days.entries()) {
    const week = series[day]!;
    const close = Number(week["4. close"]);
    const previous = days[i + 1] ? series[days[i + 1]!] : undefined;
    const step = previous ? ratio(week) / ratio(previous) : 1;
    let split = 1;
    if (step > 1.2 || step < 0.8) {
      const round = Math.round(step * 2) / 2;
      split = round > 0 && Math.abs(step / round - 1) < 0.02 ? round : step;
    }
    // A split in mid-week leaves that week's earlier prices on the old scale.
    const onCloseScale = (price: number) =>
      Math.abs(Math.log(price / split / close)) < Math.abs(Math.log(price / close)) ? price / split : price;
    candles.push({
      time: Date.parse(`${day}T00:00:00Z`) / 1000,
      open: onCloseScale(Number(week["1. open"])) / factor,
      high: onCloseScale(Number(week["2. high"])) / factor,
      low: onCloseScale(Number(week["3. low"])) / factor,
      close: close / factor,
      volume: Number(week["6. volume"]) * factor,
    });
    factor *= split;
  }
  return candles.reverse();
}
