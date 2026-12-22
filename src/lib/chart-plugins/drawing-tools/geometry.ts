import type { DrawingLine } from "../../../pages/trading/constants";

export interface Pt {
  x: number;
  y: number;
}

export function dist(a: Pt, b: Pt): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Distance from point p to the line segment a→b. */
export function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const lenSq = abx * abx + aby * aby;
  if (lenSq === 0) return dist(p, a);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / lenSq));
  return dist(p, { x: a.x + t * abx, y: a.y + t * aby });
}

/** Constrain p to the nearest 45° increment around anchor (Shift-snap). */
export function snapAngle(anchor: Pt, p: Pt): Pt {
  const dx = p.x - anchor.x;
  const dy = p.y - anchor.y;
  const r = Math.hypot(dx, dy);
  if (r < 1) return p;
  const step = Math.PI / 4;
  const angle = Math.round(Math.atan2(dy, dx) / step) * step;
  return { x: anchor.x + r * Math.cos(angle), y: anchor.y + r * Math.sin(angle) };
}

/**
 * Outline of a filled arrow marker (TradingView style) from tail `a` to tip `b`:
 * a shaft that widens from tail to head, then a wide triangular head. Sizes
 * scale with the arrow's length, with floors so short arrows stay legible.
 */
export function arrowMarkerPolygon(a: Pt, b: Pt): Pt[] {
  const len = dist(a, b);
  if (len < 1) return [];
  const ux = (b.x - a.x) / len;
  const uy = (b.y - a.y) / len;
  const nx = -uy;
  const ny = ux;
  const headLen = Math.min(Math.max(len * 0.3, 10), len * 0.6);
  const headHalf = Math.max(len * 0.15, 7);
  const neckHalf = Math.max(len * 0.05, 3);
  const tailHalf = Math.max(len * 0.025, 2);
  const neck = { x: b.x - ux * headLen, y: b.y - uy * headLen };
  const off = (p: Pt, w: number): Pt => ({ x: p.x + nx * w, y: p.y + ny * w });
  return [
    off(a, tailHalf),
    off(neck, neckHalf),
    off(neck, headHalf),
    b,
    off(neck, -headHalf),
    off(neck, -neckHalf),
    off(a, -tailHalf),
  ];
}

/** Even-odd ray cast: true if p is inside the polygon. */
export function pointInPolygon(p: Pt, poly: readonly Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const pi = poly[i]!;
    const pj = poly[j]!;
    if (pi.y > p.y !== pj.y > p.y && p.x < ((pj.x - pi.x) * (p.y - pi.y)) / (pj.y - pi.y) + pi.x) {
      inside = !inside;
    }
  }
  return inside;
}

/** True if p is inside the box spanned by two corners, expanded by tolerance. */
export function pointInBox(
  p: Pt,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  tolerance: number,
): boolean {
  const minX = Math.min(x1, x2) - tolerance;
  const maxX = Math.max(x1, x2) + tolerance;
  const minY = Math.min(y1, y2) - tolerance;
  const maxY = Math.max(y1, y2) + tolerance;
  return p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY;
}

/** A copy of a drawing shifted in time, under a new id (paste and clone). */
export function offsetCopy(d: DrawingLine, dt: number): DrawingLine {
  return {
    ...d,
    id: crypto.randomUUID(),
    time: d.time != null ? d.time + dt : undefined,
    time2: d.time2 != null ? d.time2 + dt : undefined,
    time3: d.time3 != null ? d.time3 + dt : undefined,
    points: d.points?.map((p) => ({ ...p, time: p.time + dt })),
  };
}
