import { safeStorage } from "../../src/lib/safe-storage.ts";
import type { Candle } from "../../src/services/schemas.ts";

/**
 * Stock history kept in your own Supabase project, for hosts that cannot ship
 * the files of `pnpm run fetch:history`. Rows live in a `velas` table that only
 * accounts listed in `duenos` can read, so the user signs in once per device.
 * Uses the REST endpoints directly; no client library.
 */

export interface SupabaseHistoryConfig {
  url: string;
  /** The publishable key. It is public; row-level security protects the data. */
  publishableKey: string;
}

export interface HistoryRange {
  limit: number;
  /** Exclusive upper bound, epoch ms. */
  toMs: number;
  fromMs?: number;
}

const SESSION_KEY = "oc-history-session";
const TIMEOUT_MS = 15_000;

interface Token {
  value: string;
  expiresAt: number;
}

interface TokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
}

interface Row {
  ts: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export function createSupabaseHistory(config: SupabaseHistoryConfig, doFetch: typeof fetch) {
  const base = config.url.replace(/\/+$/, "");
  let token: Token | null = null;
  let refreshing: Promise<string | null> | null = null;

  const requestToken = (grant: "password" | "refresh_token", body: object) =>
    doFetch(`${base}/auth/v1/token?grant_type=${grant}`, {
      method: "POST",
      headers: { apikey: config.publishableKey, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

  const keep = (session: TokenResponse): string => {
    // A minute early, so a token never expires on its way to the server.
    token = { value: session.access_token, expiresAt: Date.now() + (session.expires_in - 60) * 1000 };
    safeStorage.setItem(SESSION_KEY, session.refresh_token);
    return session.access_token;
  };

  const forget = () => {
    token = null;
    safeStorage.removeItem(SESSION_KEY);
  };

  /** Null when signed out. Refresh tokens are single-use, so callers share one refresh. */
  const accessToken = (): Promise<string | null> => {
    if (token && Date.now() < token.expiresAt) return Promise.resolve(token.value);
    const saved = safeStorage.getItem(SESSION_KEY);
    if (!saved) return Promise.resolve(null);
    refreshing ??= (async () => {
      const response = await requestToken("refresh_token", { refresh_token: saved });
      if (response.ok) return keep((await response.json()) as TokenResponse);
      // A rejected token is final; anything else may work next time.
      if (response.status === 400 || response.status === 401) {
        forget();
        return null;
      }
      throw new Error(`Sign-in refresh failed: ${response.status}`);
    })().finally(() => {
      refreshing = null;
    });
    return refreshing;
  };

  const select = async <T>(table: string, params: URLSearchParams, bearer: string): Promise<T[]> => {
    const response = await doFetch(`${base}/rest/v1/${table}?${params.toString()}`, {
      headers: { apikey: config.publishableKey, Authorization: `Bearer ${bearer}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`History database failed: ${response.status}`);
    return (await response.json()) as T[];
  };

  return {
    isSignedIn: () => Promise.resolve(safeStorage.getItem(SESSION_KEY) !== null),

    signIn: async (email: string, password: string): Promise<void> => {
      const response = await requestToken("password", { email, password });
      if (!response.ok) throw new Error("Wrong email or password.");
      const session = (await response.json()) as TokenResponse;
      // Without this an account with no access would look signed in and show nothing.
      const owner = await select("duenos", new URLSearchParams({ select: "user_id" }), session.access_token);
      if (owner.length === 0) throw new Error("This account has no access to the history.");
      keep(session);
    },

    signOut: (): Promise<void> => {
      forget();
      return Promise.resolve();
    },

    /** Bars before `toMs`, oldest first; empty when signed out. */
    load: async (symbol: string, timeframe: string, range: HistoryRange): Promise<Candle[]> => {
      const bearer = await accessToken();
      if (!bearer) return [];
      const params = new URLSearchParams({
        select: "ts,o,h,l,c,v",
        fuente: "eq.yahoo",
        simbolo: `eq.${symbol}`,
        tf: `eq.${timeframe}`,
        order: "ts.desc",
        limit: String(range.limit),
      });
      params.append("ts", `lt.${new Date(range.toMs).toISOString()}`);
      if (range.fromMs != null) params.append("ts", `gte.${new Date(range.fromMs).toISOString()}`);
      const rows = await select<Row>("velas", params, bearer);
      return rows.reverse().map((r) => ({
        time: Date.parse(r.ts) / 1000,
        open: Number(r.o),
        high: Number(r.h),
        low: Number(r.l),
        close: Number(r.c),
        volume: Number(r.v),
      }));
    },
  };
}
