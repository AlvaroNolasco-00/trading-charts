import { beforeEach, describe, expect, it } from "vitest";
import {
  getChartPreferencesFromStorage,
  updateChartPreferences,
} from "../hooks/useChartPreferences.ts";

describe("chart preferences: active indicators", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("defaults to EMA 10, EMA 55, Squeeze Momentum, DMI + ADX and the volume profile", () => {
    const prefs = getChartPreferencesFromStorage();
    expect(prefs.activeIndicators).toEqual(["EMA", "EMA2", "SQZMOM", "DMI"]);
    expect(prefs.activePlugins).toEqual(["volume-profile"]);
  });

  it("round-trips the selection through storage", () => {
    updateChartPreferences({ activeIndicators: ["RSI", "DMI"] });
    expect(getChartPreferencesFromStorage().activeIndicators).toEqual(["RSI", "DMI"]);

    updateChartPreferences({ activeIndicators: [] });
    expect(getChartPreferencesFromStorage().activeIndicators).toEqual([]);
  });

  it("defaults the price scale to linear and persists the logarithmic toggle", () => {
    expect(getChartPreferencesFromStorage().logScale).toBe(false);
    updateChartPreferences({ logScale: true });
    expect(getChartPreferencesFromStorage().logScale).toBe(true);
    updateChartPreferences({ logScale: false });
    expect(getChartPreferencesFromStorage().logScale).toBe(false);
  });

  it("keeps other preferences when the selection changes", () => {
    updateChartPreferences({ activePlugins: ["volume-profile"] });
    updateChartPreferences({ activeIndicators: ["MACD"] });
    const prefs = getChartPreferencesFromStorage();
    expect(prefs.activePlugins).toEqual(["volume-profile"]);
    expect(prefs.activeIndicators).toEqual(["MACD"]);
  });
});
