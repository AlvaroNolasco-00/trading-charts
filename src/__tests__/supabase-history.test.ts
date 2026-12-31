import { afterEach, describe, expect, it, vi } from "vitest";
import { createBinanceMarketData } from "../../examples/binance-adapter/binance-adapter";
import { createSupabaseSession } from "../../examples/binance-adapter/supabase-session";
import { safeStorage } from "../lib/safe-storage";

const SESSION = "oc-history-session";

interface Row {
  user_id: string;
  email: string;
  estado: string;
  es_admin: boolean;
}

const row = (estado = "aprobado", es_admin = false): Row => ({
  user_id: "u",
  email: "me@example.com",
  estado,
  es_admin,
});

function setup({
  account = row() as Row | null,
  auth = 200,
  authBody = {} as object,
  refresh = 200,
  expiresIn = 3600,
  patched = [{ user_id: "x" }] as object[],
} = {}) {
  const state = { account, offline: false };
  const calls: { url: URL; method: string; headers: Record<string, string>; body: string }[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = String(input);
    if (raw.startsWith("/history/")) return new Response("", { status: 404 });
    if (state.offline) throw new TypeError("Failed to fetch");
    const url = new URL(raw);
    const method = init?.method ?? "GET";
    calls.push({ url, method, headers: (init?.headers ?? {}) as Record<string, string>, body: String(init?.body ?? "") });
    const session = { access_token: "access", refresh_token: "next", expires_in: expiresIn, user: { id: "u" } };
    if (url.pathname === "/auth/v1/logout") return new Response(null, { status: 204 });
    if (url.searchParams.get("grant_type") === "refresh_token") return Response.json(session, { status: refresh });
    if (url.pathname.startsWith("/auth/v1/")) return Response.json({ ...session, ...authBody }, { status: auth });
    if (url.pathname === "/rest/v1/app_usuarios") {
      if (method === "PATCH") return Response.json(patched);
      if (url.searchParams.has("estado")) return Response.json([{ user_id: "x", email: "x@example.com" }]);
      return Response.json(state.account ? [state.account] : []);
    }
    // Newest first, as ordered by the query.
    return Response.json([
      { ts: "2026-03-16T00:00:00+00:00", o: 11, h: 13, l: 10, c: 12, v: 7 },
      { ts: "2026-03-09T00:00:00+00:00", o: 10, h: 12, l: 9, c: 11, v: 5 },
    ]);
  }) as unknown as typeof fetch;
  const session = createSupabaseSession({ url: "https://db.example/", publishableKey: "sb_publishable_x" }, fetchImpl);
  const data = createBinanceMarketData({ symbols: ["NVDA.US"], fetchImpl, historyBaseUrl: "/history", session });
  const listed = async () => (await data.getSymbols()).map((s) => s.name);
  return { state, account: session.account, data, listed, calls, paths: () => calls.map((c) => c.url.pathname) };
}

afterEach(() => {
  safeStorage.removeItem(SESSION);
  safeStorage.removeItem("oc-account");
});

describe("accounts", () => {
  it("starts signed out without asking the server", async () => {
    const { account, calls } = setup();
    expect(await account.current()).toEqual({ status: "signed-out" });
    expect(calls).toEqual([]);
  });

  it("registers an account that waits for approval, and learns when it comes", async () => {
    const { state, account, listed, paths } = setup({ account: row("pendiente") });
    const seen: string[] = [];
    account.subscribe((a) => seen.push(a.status));
    const created = await account.register("me@example.com", "long enough");
    expect(created).toEqual({ status: "pending", id: "u", email: "me@example.com", isAdmin: false });
    expect(paths()).toContain("/auth/v1/signup");
    expect(await listed()).toEqual([]);

    state.account = row("aprobado");
    await account.refresh();
    expect(await listed()).toEqual(["NVDA.US"]);
    expect(seen).toEqual(["pending", "approved"]);
  });

  it("treats a rejected account as one without access", async () => {
    const { account, listed } = setup({ account: row("rechazado") });
    expect((await account.signIn("me@example.com", "x")).status).toBe("rejected");
    expect(await listed()).toEqual([]);
  });

  it("explains why signing in or registering failed", async () => {
    const wrong = setup({ auth: 400, authBody: { error_code: "invalid_credentials", msg: "Invalid login credentials" } });
    await expect(wrong.account.signIn("a@b.c", "x")).rejects.toThrow("Wrong email or password.");
    const taken = setup({ auth: 422, authBody: { error_code: "user_already_exists", msg: "User already registered" } });
    await expect(taken.account.register("a@b.c", "x")).rejects.toThrow("User already registered");
    const confirm = setup({ authBody: { access_token: undefined } });
    await expect(confirm.account.register("a@b.c", "x")).rejects.toThrow("Confirm your email");
    expect(safeStorage.getItem(SESSION)).toBeNull();
  });

  it("forgets the account on sign-out", async () => {
    const { account, listed, paths } = setup();
    await account.signIn("me@example.com", "x");
    expect(await listed()).toEqual(["NVDA.US"]);
    await account.signOut();
    expect(paths().at(-1)).toBe("/auth/v1/logout");
    expect(await account.current()).toEqual({ status: "signed-out" });
    expect(await listed()).toEqual([]);
    expect(safeStorage.getItem(SESSION)).toBeNull();
    expect(safeStorage.getItem("oc-account")).toBeNull();
  });

  it("keeps the last known account without network", async () => {
    await setup().account.signIn("me@example.com", "x");
    const next = setup();
    next.state.offline = true;
    expect((await next.account.current()).status).toBe("approved");
  });

  it("does not bring the account back when sign-out happens during a refresh", async () => {
    const { account } = setup();
    await account.signIn("me@example.com", "x");
    const refreshing = account.refresh();
    await account.signOut();
    await refreshing;
    expect((await account.current()).status).toBe("signed-out");
  });

  it("lets an admin list and resolve requests", async () => {
    const { account, calls } = setup({ account: row("aprobado", true) });
    expect((await account.signIn("me@example.com", "x")).isAdmin).toBe(true);
    expect(await account.listRequests()).toEqual([{ id: "x", label: "x@example.com" }]);
    await account.resolveRequest("x", true);
    const call = calls.at(-1)!;
    expect([call.method, call.url.searchParams.get("user_id"), call.body]).toEqual([
      "PATCH",
      "eq.x",
      JSON.stringify({ estado: "aprobado" }),
    ]);
  });

  it("reports a resolution the access rules ignored", async () => {
    const { account } = setup({ patched: [] });
    await account.signIn("me@example.com", "x");
    await expect(account.resolveRequest("x", true)).rejects.toThrow("could not be updated");
  });
});

describe("stock history from the user's database", () => {
  const TO = Date.UTC(2026, 2, 23);
  const weekly = { symbol: "NVDA.US", timeframe: "1w", limit: 300, toMs: TO };

  it("asks the database for nothing and lists no shares while signed out", async () => {
    const { data, listed, calls } = setup();
    expect(await data.getCandles(weekly)).toEqual([]);
    expect(await listed()).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("reads the requested window once signed in", async () => {
    const { account, data, calls } = setup();
    await account.signIn("me@example.com", "secret");
    const candles = await data.getCandles(weekly);
    expect(candles.map((c) => [c.time, c.close])).toEqual([
      [Date.UTC(2026, 2, 9) / 1000, 11],
      [Date.UTC(2026, 2, 16) / 1000, 12],
    ]);
    const query = calls.find((c) => c.url.searchParams.get("tf") === "eq.1w")!;
    expect(query.url.searchParams.get("simbolo")).toBe("eq.NVDA");
    expect(query.url.searchParams.get("tf")).toBe("eq.1w");
    expect(query.url.searchParams.get("limit")).toBe("300");
    expect(query.url.searchParams.getAll("ts")).toEqual([`lt.${new Date(TO).toISOString()}`]);
    expect(query.headers).toEqual({ apikey: "sb_publishable_x", Authorization: "Bearer access" });
  });

  it("restores a saved session with one refresh for concurrent loads", async () => {
    safeStorage.setItem(SESSION, "saved");
    const { data, calls, paths } = setup();
    await Promise.all([data.getCandles(weekly), data.getCandles({ ...weekly, timeframe: "1d" })]);
    expect(paths().filter((p) => p === "/auth/v1/token")).toHaveLength(1);
    expect(calls[0]!.body).toBe(JSON.stringify({ refresh_token: "saved" }));
    expect(safeStorage.getItem(SESSION)).toBe("next");
  });

  it("signs out when the saved session is rejected, but not on a server error", async () => {
    safeStorage.setItem(SESSION, "saved");
    await expect(setup({ refresh: 500 }).data.getCandles(weekly)).rejects.toThrow("500");
    expect(safeStorage.getItem(SESSION)).toBe("saved");

    expect(await setup({ refresh: 400 }).data.getCandles(weekly)).toEqual([]);
    expect(safeStorage.getItem(SESSION)).toBeNull();
  });
});
