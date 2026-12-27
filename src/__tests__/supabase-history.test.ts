import { afterEach, describe, expect, it, vi } from "vitest";
import { createBinanceMarketData } from "../../examples/binance-adapter/binance-adapter";
import { safeStorage } from "../lib/safe-storage";

describe("stock history from the user's database", () => {
  const historyDatabase = { url: "https://db.example/", publishableKey: "sb_publishable_x" };
  afterEach(() => {
    safeStorage.removeItem("oc-history-session");
  });

  function setup({ owner = true, password = true, refresh = 200, expiresIn = 3600 } = {}) {
    const calls: { url: URL; headers: Record<string, string>; body: string }[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const raw = String(input);
      if (raw.startsWith("/history/")) return new Response("", { status: 404 });
      const url = new URL(raw);
      calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string>, body: String(init?.body ?? "") });
      if (url.pathname === "/auth/v1/token") {
        const status = url.searchParams.get("grant_type") === "password" ? (password ? 200 : 400) : refresh;
        return Response.json({ access_token: "access", refresh_token: "next", expires_in: expiresIn }, { status });
      }
      if (url.pathname === "/rest/v1/duenos") return Response.json(owner ? [{ user_id: "u" }] : []);
      // Newest first, as ordered by the query.
      return Response.json([
        { ts: "2026-03-16T00:00:00+00:00", o: 11, h: 13, l: 10, c: 12, v: 7 },
        { ts: "2026-03-09T00:00:00+00:00", o: 10, h: 12, l: 9, c: 11, v: 5 },
      ]);
    }) as unknown as typeof fetch;
    const create = () =>
      createBinanceMarketData({ symbols: ["NVDA.US"], fetchImpl, historyBaseUrl: "/history", historyDatabase });
    const paths = () => calls.map((c) => c.url.pathname);
    return { data: create(), create, calls, paths };
  }
  const TO = Date.UTC(2026, 2, 23);
  const weekly = { symbol: "NVDA.US", timeframe: "1w", limit: 300, toMs: TO };

  it("asks the database for nothing while signed out", async () => {
    const { data, calls } = setup();
    expect(await data.getCandles(weekly)).toEqual([]);
    expect(calls).toEqual([]);
    // Still listed: signing in is what fills the chart.
    expect((await data.getSymbols()).map((s) => s.name)).toEqual(["NVDA.US"]);
  });

  it("reads the requested window once signed in", async () => {
    const { data, calls } = setup();
    await data.historyLogin!.signIn("me@example.com", "secret");
    const candles = await data.getCandles(weekly);
    expect(candles.map((c) => [c.time, c.close])).toEqual([
      [Date.UTC(2026, 2, 9) / 1000, 11],
      [Date.UTC(2026, 2, 16) / 1000, 12],
    ]);
    const query = calls.at(-1)!;
    expect(query.url.searchParams.get("simbolo")).toBe("eq.NVDA");
    expect(query.url.searchParams.get("tf")).toBe("eq.1w");
    expect(query.url.searchParams.get("limit")).toBe("300");
    expect(query.url.searchParams.getAll("ts")).toEqual([`lt.${new Date(TO).toISOString()}`]);
    expect(query.headers).toEqual({ apikey: "sb_publishable_x", Authorization: "Bearer access" });
  });

  it("rejects a wrong password and an account with no access", async () => {
    await expect(setup({ password: false }).data.historyLogin!.signIn("a@b.c", "x")).rejects.toThrow("Wrong email");
    const { data } = setup({ owner: false });
    await expect(data.historyLogin!.signIn("a@b.c", "x")).rejects.toThrow("no access");
    expect(await data.historyLogin!.isSignedIn()).toBe(false);
  });

  it("restores a saved session with one refresh for concurrent loads", async () => {
    safeStorage.setItem("oc-history-session", "saved");
    const { data, calls, paths } = setup();
    await Promise.all([data.getCandles(weekly), data.getCandles({ ...weekly, timeframe: "1d" })]);
    expect(paths().filter((p) => p === "/auth/v1/token")).toHaveLength(1);
    expect(calls[0]!.body).toBe(JSON.stringify({ refresh_token: "saved" }));
    expect(safeStorage.getItem("oc-history-session")).toBe("next");
  });

  it("signs out when the saved session is rejected, but not on a server error", async () => {
    safeStorage.setItem("oc-history-session", "saved");
    await expect(setup({ refresh: 500 }).data.getCandles(weekly)).rejects.toThrow("500");
    expect(safeStorage.getItem("oc-history-session")).toBe("saved");

    expect(await setup({ refresh: 400 }).data.getCandles(weekly)).toEqual([]);
    expect(safeStorage.getItem("oc-history-session")).toBeNull();
  });
});
