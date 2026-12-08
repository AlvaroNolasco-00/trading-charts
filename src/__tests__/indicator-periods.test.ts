import { describe, expect, it } from "vitest";
import { normalizePeriod } from "../lib/indicator-periods.ts";

describe("normalizePeriod", () => {
  it("rounds and clamps typed periods", () => {
    expect(normalizePeriod(10)).toBe(10);
    expect(normalizePeriod(55.4)).toBe(55);
    expect(normalizePeriod(0)).toBe(1);
    expect(normalizePeriod(5000)).toBe(1000);
  });

  it("rejects values that are not numbers", () => {
    expect(normalizePeriod(Number("abc"))).toBeNull();
    expect(normalizePeriod(Infinity)).toBeNull();
  });
});
