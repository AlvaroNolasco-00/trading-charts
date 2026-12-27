import type { AccountRequest, AccountService, UserAccount } from "../../src/adapter/types.ts";
import { safeStorage } from "../../src/lib/safe-storage.ts";

/**
 * Accounts kept in your own Supabase project: sign-up, sign-in and the approval
 * an admin gives each new account. The tables and access rules are in
 * supabase/migrations. Uses the REST endpoints directly; no client library.
 */

export interface SupabaseConfig {
  url: string;
  /** The publishable key. It is public; row-level security protects the data. */
  publishableKey: string;
}

const SESSION_KEY = "oc-history-session";
/** Last known account, so a device without network keeps showing its own data. */
const ACCOUNT_KEY = "oc-account";
const TIMEOUT_MS = 15_000;

const SIGNED_OUT: UserAccount = { status: "signed-out" };
const STATUS = { pendiente: "pending", aprobado: "approved", rechazado: "rejected" } as const;

interface Token {
  value: string;
  expiresAt: number;
}

interface TokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  user: { id: string };
}

interface AccountRow {
  user_id: string;
  email: string;
  estado: keyof typeof STATUS;
  es_admin: boolean;
}

export type SupabaseSession = ReturnType<typeof createSupabaseSession>;

/** The project configured at build time, if any. */
export function supabaseConfigFromEnv(): SupabaseConfig | undefined {
  const url = import.meta.env.VITE_SUPABASE_URL;
  const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  return url && publishableKey ? { url, publishableKey } : undefined;
}

export function createSupabaseSession(
  config: SupabaseConfig,
  doFetch: typeof fetch = globalThis.fetch.bind(globalThis),
) {
  const base = config.url.replace(/\/+$/, "");
  const listeners = new Set<(account: UserAccount) => void>();
  let token: Token | null = null;
  let userId: string | null = null;
  let refreshing: Promise<string | null> | null = null;
  let account: UserAccount | null = null;
  let loading: Promise<UserAccount> | null = null;

  const setAccount = (next: UserAccount): UserAccount => {
    const changed = JSON.stringify(next) !== JSON.stringify(account);
    account = next;
    if (next.status === "signed-out") safeStorage.removeItem(ACCOUNT_KEY);
    else safeStorage.setJSON(ACCOUNT_KEY, next);
    if (changed) for (const listener of [...listeners]) listener(next);
    return next;
  };

  const postAuth = (path: string, body: object, bearer?: string) =>
    doFetch(`${base}/auth/v1/${path}`, {
      method: "POST",
      headers: {
        apikey: config.publishableKey,
        "Content-Type": "application/json",
        ...(bearer && { Authorization: `Bearer ${bearer}` }),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

  const keep = (session: TokenResponse): string => {
    // A minute early, so a token never expires on its way to the server.
    token = { value: session.access_token, expiresAt: Date.now() + (session.expires_in - 60) * 1000 };
    userId = session.user.id;
    safeStorage.setItem(SESSION_KEY, session.refresh_token);
    return session.access_token;
  };

  const forget = () => {
    token = null;
    userId = null;
    safeStorage.removeItem(SESSION_KEY);
    setAccount(SIGNED_OUT);
  };

  /** Null when signed out. Refresh tokens are single-use, so callers share one refresh. */
  const accessToken = (): Promise<string | null> => {
    if (token && Date.now() < token.expiresAt) return Promise.resolve(token.value);
    const saved = safeStorage.getItem(SESSION_KEY);
    if (!saved) return Promise.resolve(null);
    refreshing ??= (async () => {
      const response = await postAuth("token?grant_type=refresh_token", { refresh_token: saved });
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

  /** A request as the signed-in user; null when signed out. Rejects on an error status. */
  const request = async (path: string, init: RequestInit = {}): Promise<Response | null> => {
    const bearer = await accessToken();
    if (!bearer) return null;
    const response = await doFetch(`${base}${path}`, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      ...init,
      headers: {
        apikey: config.publishableKey,
        Authorization: `Bearer ${bearer}`,
        ...(init.headers as Record<string, string> | undefined),
      },
    });
    if (!response.ok) throw new Error(`Database request failed: ${response.status}`);
    return response;
  };

  const refresh = (): Promise<UserAccount> => {
    loading ??= (async () => {
      try {
        if (!(await accessToken())) return setAccount(SIGNED_OUT);
        const id = userId;
        const query = new URLSearchParams({ select: "user_id,email,estado,es_admin", user_id: `eq.${id}` });
        const response = await request(`/rest/v1/app_usuarios?${query.toString()}`);
        const row = response && ((await response.json()) as AccountRow[])[0];
        // Signed out while this was loading.
        if (userId !== id) return account ?? SIGNED_OUT;
        if (!row) return setAccount(SIGNED_OUT);
        return setAccount({
          status: STATUS[row.estado],
          id: row.user_id,
          email: row.email,
          isAdmin: row.es_admin,
        });
      } catch (err) {
        const known = account ?? safeStorage.getJSON<UserAccount | null>(ACCOUNT_KEY, null);
        if (!known || !safeStorage.getItem(SESSION_KEY)) throw err;
        return setAccount(known);
      }
    })().finally(() => {
      loading = null;
    });
    return loading;
  };

  const start = async (session: TokenResponse): Promise<UserAccount> => {
    // Never reuse the account of whoever was signed in before.
    await loading?.catch(() => undefined);
    account = null;
    safeStorage.removeItem(ACCOUNT_KEY);
    keep(session);
    return refresh();
  };

  const service: AccountService = {
    current: () => (account ? Promise.resolve(account) : refresh()),
    refresh,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    signIn: async (email, password) => {
      const response = await postAuth("token?grant_type=password", { email, password });
      if (!response.ok) throw new Error(await authError(response, "Wrong email or password."));
      return start((await response.json()) as TokenResponse);
    },

    register: async (email, password) => {
      const response = await postAuth("signup", { email, password });
      if (!response.ok) throw new Error(await authError(response, "Could not create the account."));
      const session = (await response.json()) as Partial<TokenResponse>;
      if (!session.access_token) throw new Error("Confirm your email from the message we sent, then sign in.");
      return start(session as TokenResponse);
    },

    signOut: async () => {
      const bearer = token?.value;
      forget();
      // This device is already signed out; telling the server is best effort.
      if (bearer) await postAuth("logout?scope=local", {}, bearer).catch(() => undefined);
    },

    listRequests: async () => {
      const query = new URLSearchParams({ select: "user_id,email", estado: "eq.pendiente", order: "creado" });
      const response = await request(`/rest/v1/app_usuarios?${query.toString()}`);
      const rows = response ? ((await response.json()) as AccountRow[]) : [];
      return rows.map((row): AccountRequest => ({ id: row.user_id, label: row.email }));
    },

    resolveRequest: async (id, approve) => {
      const query = new URLSearchParams({ user_id: `eq.${id}`, select: "user_id" });
      const response = await request(`/rest/v1/app_usuarios?${query.toString()}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Prefer: "return=representation" },
        body: JSON.stringify({ estado: approve ? "aprobado" : "rechazado" }),
      });
      // Access rules hide rows instead of failing, so count what changed.
      const rows = response ? ((await response.json()) as unknown[]) : [];
      if (rows.length === 0) throw new Error("The request could not be updated.");
    },
  };

  return {
    account: service,
    request,
    /** Whether the signed-in account may use shared data. False when that cannot be known. */
    isApproved: () =>
      service.current().then(
        (current) => current.status === "approved",
        () => false,
      ),
  };
}

/** The server's own explanation when it helps, e.g. a password that is too short. */
async function authError(response: Response, fallback: string): Promise<string> {
  const body = (await response.json().catch(() => null)) as { error_code?: string; msg?: string } | null;
  if (response.status >= 500) return "The account service is not available. Try again later.";
  if (!body?.msg || body.error_code === "invalid_credentials") return fallback;
  return body.msg;
}
