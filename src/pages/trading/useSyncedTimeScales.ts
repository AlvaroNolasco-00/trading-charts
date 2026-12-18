import { useEffect } from "react";
import type { ISeriesApi, LogicalRange } from "lightweight-charts";
import type { ChartHandle } from "./ChartPanel.tsx";

/**
 * Keeps two charts' time scales in step: panning or zooming one moves the
 * other the same way.
 *
 * The charts may hold different symbols, so their bars need not line up by
 * index (different history depth, different trading hours). The follower's
 * range is the leader's range shifted so that the bar at the leader's right
 * edge lands on the follower's bar at the same time (or the last one before
 * it). The width in bars is kept, which is what carries the zoom across.
 */
export function useSyncedTimeScales(
  a: ChartHandle | null,
  b: ChartHandle | null,
  enabled: boolean,
): void {
  useEffect(() => {
    if (!enabled || !a || !b) return;

    // The range each chart was last told to show. A change event that merely
    // echoes it is ours, not the user's, and must not bounce back.
    const applied = new Map<ChartHandle, LogicalRange>();

    const follow = (src: ChartHandle, dst: ChartHandle, range: LogicalRange | null) => {
      if (!range) return;
      const echo = applied.get(src);
      if (echo && sameRange(echo, range)) {
        applied.delete(src);
        return;
      }
      const shift = indexShift(src.series, dst.series, range.to);
      if (shift == null) return;
      const next = { from: range.from + shift, to: range.to + shift } as LogicalRange;
      const current = dst.chart.timeScale().getVisibleLogicalRange();
      if (current && sameRange(current, next)) return;
      applied.set(dst, next);
      try {
        dst.chart.timeScale().setVisibleLogicalRange(next);
      } catch {
        // The chart is being torn down (theme switch, unmount).
      }
    };

    const onA = (range: LogicalRange | null) => follow(a, b, range);
    const onB = (range: LogicalRange | null) => follow(b, a, range);

    // Line the follower up with the leader as soon as sync turns on.
    try {
      follow(a, b, a.chart.timeScale().getVisibleLogicalRange());
      a.chart.timeScale().subscribeVisibleLogicalRangeChange(onA);
      b.chart.timeScale().subscribeVisibleLogicalRangeChange(onB);
    } catch {
      return;
    }
    return () => {
      try {
        a.chart.timeScale().unsubscribeVisibleLogicalRangeChange(onA);
      } catch {
        // Already removed.
      }
      try {
        b.chart.timeScale().unsubscribeVisibleLogicalRangeChange(onB);
      } catch {
        // Already removed.
      }
    };
  }, [a, b, enabled]);
}

function sameRange(x: LogicalRange, y: LogicalRange): boolean {
  return Math.abs(x.from - y.from) < 1e-6 && Math.abs(x.to - y.to) < 1e-6;
}

/**
 * How many bars to add to a logical index of `src` to reach the bar of `dst`
 * at the same time. Null while either chart has no bars.
 */
export function indexShift(
  src: Pick<ISeriesApi<"Candlestick">, "data">,
  dst: Pick<ISeriesApi<"Candlestick">, "data">,
  logicalIndex: number,
): number | null {
  const srcData = src.data();
  const dstData = dst.data();
  if (srcData.length === 0 || dstData.length === 0) return null;

  // Anchor on the leader's right-edge bar (clamped: the right margin past the
  // last bar has no time of its own).
  const srcIdx = Math.max(0, Math.min(srcData.length - 1, Math.round(logicalIndex)));
  const time = srcData[srcIdx]!.time;
  if (typeof time !== "number") return dstData.length - srcData.length;

  // Last follower bar at or before that time.
  let lo = 0;
  let hi = dstData.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const t = dstData[mid]!.time;
    if (typeof t !== "number") return dstData.length - srcData.length;
    if (t <= time) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  // Everything in the follower is newer: align on its first bar.
  return Math.max(found, 0) - srcIdx;
}
