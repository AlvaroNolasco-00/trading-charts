import { beforeEach, describe, expect, it } from "vitest";
import {
  getChartPreferencesFromStorage,
  updateChartPreferences,
} from "../hooks/useChartPreferences.ts";

describe("chart preferences: active indicators", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("defaults to no indicators", () => {
    expect(getChartPreferencesFromStorage().activeIndicators).toEqual([]);
  });

  it("round-trips the selection through storage", () => {
    updateChartPreferences({ activeIndicators: ["RSI", "DMI"] });
    expect(getChartPreferencesFromStorage().activeIndicators).toEqual(["RSI", "DMI"]);

    updateChartPreferences({ activeIndicators: [] });
    expect(getChartPreferencesFromStorage().activeIndicators).toEqual([]);
  });

  it("keeps other preferences when the selection changes", () => {
    updateChartPreferences({ activePlugins: ["volume-profile"] });
    updateChartPreferences({ activeIndicators: ["MACD"] });
    const prefs = getChartPreferencesFromStorage();
    expect(prefs.activePlugins).toEqual(["volume-profile"]);
    expect(prefs.activeIndicators).toEqual(["MACD"]);
  });
});
