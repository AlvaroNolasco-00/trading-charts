// Elliott wave maths: labels, Fibonacci ratios and the classic impulse rules.
// Pure functions; lengths are measured in arithmetic (not logarithmic) price.

/** "impulse" counts 0-1-2-3-4-5, "abc" counts 0-A-B-C. */
export type ElliottPattern = "impulse" | "abc";

/** A wave pivot in chart data space (unix-seconds time + price). */
export interface WavePoint {
  time: number;
  price: number;
}

export interface ElliottViolation {
  /** Index of the pivot that breaks the rule. */
  index: number;
  message: string;
}

export const ELLIOTT_LABELS: Record<ElliottPattern, readonly string[]> = {
  impulse: ["0", "1", "2", "3", "4", "5"],
  abc: ["0", "A", "B", "C"],
};

// For each pivot: the wave (by end index) its ratio is measured against.
// Impulse: 2 retraces 1, 3 extends 1, 4 retraces 3, 5 is compared with 1.
// ABC: B and C are compared with A.
const RATIO_BASE: Record<ElliottPattern, readonly (number | null)[]> = {
  impulse: [null, null, 1, 1, 3, 1],
  abc: [null, null, 1, 1],
};

/** Length of the wave that ends at pivot `end`. */
function waveLength(points: readonly WavePoint[], end: number): number {
  return Math.abs(points[end]!.price - points[end - 1]!.price);
}

/** Fibonacci ratio (1 = 100%) per pivot; null where none applies. */
export function elliottRatios(
  points: readonly WavePoint[],
  pattern: ElliottPattern,
): (number | null)[] {
  return points.map((_, i) => {
    const base = RATIO_BASE[pattern][i];
    if (base == null) return null;
    const baseLength = waveLength(points, base);
    return baseLength > 0 ? waveLength(points, i) / baseLength : null;
  });
}

/**
 * The three impulse rules, checked as far as the count has progressed.
 * Corrections have no hard rules (flats let B pass the start), so "abc" is
 * never flagged.
 */
export function elliottViolations(
  points: readonly WavePoint[],
  pattern: ElliottPattern,
): ElliottViolation[] {
  if (pattern !== "impulse" || points.length < 3) return [];
  const [p0, p1, p2, , p4] = points.map((p) => p.price);
  const direction = Math.sign(p1! - p0!);
  if (direction === 0) return [];

  const out: ElliottViolation[] = [];
  if (direction * (p2! - p0!) < 0) {
    out.push({ index: 2, message: "Wave 2 retraces past the start of wave 1" });
  }
  if (points.length > 5) {
    const third = waveLength(points, 3);
    if (third < waveLength(points, 1) && third < waveLength(points, 5)) {
      out.push({ index: 3, message: "Wave 3 is the shortest of 1, 3 and 5" });
    }
  }
  if (p4 !== undefined && direction * (p4 - p1!) < 0) {
    out.push({ index: 4, message: "Wave 4 overlaps wave 1" });
  }
  return out;
}

/** Replace a drawing's pivots, keeping its `price`/`time` mirrored on pivot 0. */
export function withPoints<T extends { price: number; time?: number; points?: WavePoint[] }>(
  d: T,
  points: WavePoint[],
): T {
  return { ...d, points, price: points[0]!.price, time: points[0]!.time };
}
