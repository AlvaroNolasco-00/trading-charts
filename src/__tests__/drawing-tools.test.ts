import { describe, expect, it } from "vitest";
import { hitTest } from "@/lib/chart-plugins/drawing-tools/hit-test";
import { renderEntry } from "@/lib/chart-plugins/drawing-tools/renderers";
import type { ResolvedEntry } from "@/lib/chart-plugins/drawing-tools/types";
import type { DrawingLine } from "@/pages/trading/constants";

/**
 * The rectangle's eight resize handles: four corners (both axes) and four
 * mid-edge points (one axis each), TradingView-style.
 *
 * Pane coordinates here: x grows right, y grows down; the resolver has already
 * turned prices into y, so the test only cares about the geometry.
 */

function rectangle(overrides: Partial<ResolvedEntry> = {}): ResolvedEntry {
  const d: DrawingLine = {
    id: "rect-1",
    type: "rectangle",
    price: 100,
    price2: 90,
    time: 1_700_000_000,
    time2: 1_700_003_600,
    color: "#2196F3",
  };
  return {
    d,
    x1: 100,
    y1: 100,
    x2: 300,
    y2: 200,
    state: "selected",
    ...overrides,
  };
}

function hitAt(entry: ResolvedEntry, x: number, y: number) {
  return hitTest([entry], { x, y });
}

function point(entry: ResolvedEntry, x: number, y: number) {
  const hit = hitAt(entry, x, y);
  expect(hit?.region.kind).toBe("point");
  return hit?.region.kind === "point" ? hit.region : null;
}

describe("rectangle resize handles", () => {
  it("keeps the four corner handles on both axes", () => {
    const rect = rectangle();
    expect(point(rect, 100, 100)).toMatchObject({
      timeKey: "time",
      priceKey: "price",
      cursor: "nwse-resize",
    });
    expect(point(rect, 300, 200)).toMatchObject({
      timeKey: "time2",
      priceKey: "price2",
      cursor: "nwse-resize",
    });
    expect(point(rect, 100, 200)).toMatchObject({
      timeKey: "time",
      priceKey: "price2",
      cursor: "nesw-resize",
    });
    expect(point(rect, 300, 100)).toMatchObject({
      timeKey: "time2",
      priceKey: "price",
      cursor: "nesw-resize",
    });
  });

  it("adds a mid-edge handle for every side that moves one axis", () => {
    const rect = rectangle();
    expect(point(rect, 200, 100)).toMatchObject({
      timeKey: null,
      priceKey: "price",
      cursor: "ns-resize",
    });
    expect(point(rect, 200, 200)).toMatchObject({
      timeKey: null,
      priceKey: "price2",
      cursor: "ns-resize",
    });
    expect(point(rect, 100, 150)).toMatchObject({
      timeKey: "time",
      priceKey: null,
      cursor: "ew-resize",
    });
    expect(point(rect, 300, 150)).toMatchObject({
      timeKey: "time2",
      priceKey: null,
      cursor: "ew-resize",
    });
  });

  it("maps the edge handle to the visible side when the rectangle is drawn in reverse", () => {
    // Drawn from bottom-right to top-left: time2/y2 is now the top-left side.
    const rect = rectangle({ x1: 300, y1: 200, x2: 100, y2: 100 });
    expect(point(rect, 200, 100)).toMatchObject({ timeKey: null, priceKey: "price2" });
    expect(point(rect, 200, 200)).toMatchObject({ timeKey: null, priceKey: "price" });
    expect(point(rect, 100, 150)).toMatchObject({ timeKey: "time2", priceKey: null });
    expect(point(rect, 300, 150)).toMatchObject({ timeKey: "time", priceKey: null });
  });

  it("keeps the body draggable away from the handles", () => {
    const rect = rectangle();
    expect(hitAt(rect, 200, 150)?.region.kind).toBe("body");
    expect(hitAt(rect, 200, 110)?.region.kind).toBe("body");
  });

  it("does not treat an ellipse's bounding-box edge as a handle", () => {
    const ellipse = rectangle({
      d: {
        id: "ellipse-1",
        type: "ellipse",
        price: 100,
        price2: 90,
        time: 1_700_000_000,
        time2: 1_700_003_600,
        color: "#2196F3",
      },
    });
    expect(hitAt(ellipse, 200, 100)?.region.kind).toBe("body");
    // Corners still resize it.
    expect(point(ellipse, 100, 100)).toMatchObject({ timeKey: "time", priceKey: "price" });
  });

  it("still returns nothing outside the rectangle", () => {
    expect(hitAt(rectangle(), 500, 500)).toBeNull();
  });
});

describe("arrow marker", () => {
  // Horizontal arrow, tail at x=100, tip at x=300 (length 200): head is the
  // last 60px, 30px half-width; the shaft is 10px half-width at the neck.
  function arrowMarker(): ResolvedEntry {
    const d: DrawingLine = {
      id: "arrow-1",
      type: "arrowmarker",
      price: 100,
      price2: 100,
      time: 1_700_000_000,
      time2: 1_700_003_600,
      color: "#4caf50",
    };
    return { d, x1: 100, y1: 150, x2: 300, y2: 150, state: "selected" };
  }

  it("grabs the body anywhere inside the filled outline", () => {
    expect(hitAt(arrowMarker(), 200, 150)?.region.kind).toBe("body");
    expect(hitAt(arrowMarker(), 250, 170)?.region.kind).toBe("body"); // head wing, ±25px at x=250
  });

  it("misses outside the outline, beside the narrow shaft", () => {
    expect(hitAt(arrowMarker(), 180, 175)).toBeNull();
  });

  it("grabs the tail and tip as anchors", () => {
    expect(hitAt(arrowMarker(), 100, 150)?.region).toMatchObject({ kind: "point", priceKey: "price" });
    expect(hitAt(arrowMarker(), 300, 150)?.region).toMatchObject({ kind: "point", priceKey: "price2" });
  });
});

describe("elliott wave count", () => {
  const count: ResolvedEntry = {
    d: { id: "ew-1", type: "elliott", pattern: "abc", price: 100, color: "#2196F3" },
    x1: null,
    y1: null,
    x2: null,
    y2: null,
    pts: [
      { x: 0, y: 200 },
      { x: 100, y: 100 },
      { x: 200, y: 160 },
    ],
    state: "selected",
  };

  it("drags a single pivot by its index", () => {
    expect(hitAt(count, 100, 100)?.region).toEqual({ kind: "vertex", index: 1 });
  });

  it("grabs the whole count by a leg", () => {
    expect(hitAt(count, 50, 150)?.region).toEqual({ kind: "body" });
  });

  it("misses away from every leg", () => {
    expect(hitAt(count, 50, 100)).toBeNull();
  });
});

describe("extended range", () => {
  const range = (extendRight: boolean) => {
    const base = rectangle();
    return { ...base, d: { ...base.d, type: "range" as const, extendRight } };
  };

  it("grabs its lines past the anchored box", () => {
    for (const y of [100, 150, 200]) {
      expect(hitAt(range(true), 500, y)?.region).toEqual({ kind: "body" });
    }
  });

  it("leaves the space between the extended lines free to pan", () => {
    expect(hitAt(range(true), 500, 125)).toBeNull();
  });

  it("does not reach past the box unless extended", () => {
    expect(hitAt(range(false), 500, 100)).toBeNull();
  });
});

describe("rectangle fill", () => {
  function fillOf(overrides: Partial<DrawingLine>): string {
    let filled = "";
    const context = {
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 0,
      save() {},
      restore() {},
      strokeRect() {},
      setLineDash() {},
      fillRect() {
        filled = this.fillStyle;
      },
    };
    const scope = { context, horizontalPixelRatio: 1, verticalPixelRatio: 1 };
    const entry = rectangle({ state: "normal" });
    renderEntry(
      scope as unknown as Parameters<typeof renderEntry>[0],
      { ...entry, d: { ...entry.d, ...overrides } },
      { accountEquity: 0, priceFormat: String },
    );
    return filled;
  }

  it("defaults to the line color", () => {
    expect(fillOf({})).toBe("rgba(33, 150, 243, 0.14)");
  });

  it("uses the chosen fill color and opacity", () => {
    expect(fillOf({ fillColor: "#ff0000", fillOpacity: 0.5 })).toBe("rgba(255, 0, 0, 0.5)");
  });
});
