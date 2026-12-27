import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDemoAdapter } from "../adapter/demo";
import { setAdapter } from "../adapter/registry";
import type { AccountService, UserAccount } from "../adapter/types";
import { getChartPreferencesFromStorage, updateChartPreferences } from "../hooks/useChartPreferences";
import { useChartDrawings } from "../hooks/useChartDrawings";
import { useSettingsSync } from "../hooks/useSettingsSync";
import type { DrawingLine } from "../pages/trading/constants";

function install(stored: Record<string, string> = {}, delay = 5) {
  const listeners = new Set<(a: UserAccount) => void>();
  let account: UserAccount = { status: "signed-out" };
  const store = new Map(Object.entries(stored));
  const wait = () => new Promise((resolve) => setTimeout(resolve, delay));
  const change = (next: UserAccount) => {
    account = next;
    for (const l of listeners) l(next);
  };
  const service = {
    current: () => Promise.resolve(account),
    refresh: () => Promise.resolve(account),
    subscribe: (l: (a: UserAccount) => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  } as unknown as AccountService;
  const own = (key: string) => `${account.status === "approved" ? account.id : "device"}/${key}`;
  setAdapter({
    ...createDemoAdapter(),
    account: service,
    storage: {
      get: async (key) => {
        const id = own(key);
        await wait();
        return store.get(id) ?? null;
      },
      set: async (key, value) => {
        const id = own(key);
        await wait();
        store.set(id, value);
      },
      remove: async (key) => void store.delete(own(key)),
    },
  });
  return { store, signIn: (id = "u") => change({ status: "approved", id }), signOut: () => change({ status: "signed-out" }) };
}

const line = (id: string) => ({ id, type: "horizontal", price: 1 }) as unknown as DrawingLine;
const stored = (...ids: string[]) => JSON.stringify(ids.map(line));
const comeBack = () => act(() => void document.dispatchEvent(new Event("visibilitychange")));

beforeEach(() => {
  localStorage.clear();
  vi.useRealTimers();
});

describe("drawings follow the account", () => {
  const setup = () => renderHook(({ symbol }) => useChartDrawings(symbol, "1h"), { initialProps: { symbol: "A" } });
  const ids = (hook: ReturnType<typeof setup>) => hook.result.current.drawings.map((x) => x.id);

  it("shows the account's drawings while signed in, and picks up changes on return", async () => {
    const { store, signIn, signOut } = install({ "device/oc_drawings_A": stored("local"), "u/oc_drawings_A": stored("mine") });
    const hook = setup();
    await waitFor(() => expect(ids(hook)).toEqual(["local"]));
    act(() => signIn());
    await waitFor(() => expect(ids(hook)).toEqual(["mine"]));
    store.set("u/oc_drawings_A", stored("mine", "phone"));
    comeBack();
    await waitFor(() => expect(ids(hook)).toEqual(["mine", "phone"]));
    act(() => signOut());
    await waitFor(() => expect(ids(hook)).toEqual(["local"]));
  });

  it("keeps every quick edit, including one made while loading", async () => {
    const { store } = install({ "device/oc_drawings_A": stored("old"), "device/oc_drawings_B": stored("b") }, 30);
    const hook = setup();
    await waitFor(() => expect(ids(hook)).toEqual(["old"]));
    hook.rerender({ symbol: "B" });
    act(() => {
      hook.result.current.addDrawing(line("x"));
      hook.result.current.addDrawing(line("y"));
    });
    await waitFor(() => expect(ids(hook)).toEqual(["b", "x", "y"]));
    act(() => hook.result.current.removeDrawing("x"));
    await waitFor(() => expect(JSON.parse(store.get("device/oc_drawings_B")!)).toHaveLength(2));
    expect(JSON.parse(store.get("device/oc_drawings_A")!)).toHaveLength(1);
  });
});

describe("settings follow the account", () => {
  const settings = (prefs: object) => JSON.stringify({ prefs, periods: { EMA: 21 }, news: {} });
  const prefs = () => getChartPreferencesFromStorage();

  it("gives a new account the device's settings, then saves changes", async () => {
    const { store, signIn } = install();
    updateChartPreferences({ candleUpColor: "#111111" });
    renderHook(() => useSettingsSync());
    act(() => signIn());
    await waitFor(() => expect(store.get("u/oc_settings")).toContain("#111111"));
    act(() => void updateChartPreferences({ candleUpColor: "#222222" }));
    await waitFor(() => expect(store.get("u/oc_settings")).toContain("#222222"), { timeout: 3000 });
  });

  it("applies the account's settings over the device's, once", async () => {
    const { store, signIn } = install({ "u/oc_settings": settings({ candleUpColor: "#333333" }) });
    updateChartPreferences({ candleUpColor: "#111111" });
    const hook = renderHook(() => useSettingsSync());
    act(() => signIn());
    await waitFor(() => expect(hook.result.current).toBe(1));
    expect(prefs().candleUpColor).toBe("#333333");
    comeBack();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(hook.result.current).toBe(1);
    store.set("u/oc_settings", settings({ candleUpColor: "#444444" }));
    comeBack();
    await waitFor(() => expect(hook.result.current).toBe(2));
    expect(prefs().candleUpColor).toBe("#444444");
  });
});
