import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSupabaseSession } from "../../examples/binance-adapter/supabase-session";
import { mergeItems, withAccount } from "../../examples/binance-adapter/supabase-storage";
import { createDemoAdapter } from "../adapter/demo";
import { safeStorage } from "../lib/safe-storage";

const KEY = "oc_drawings_SPY.US";
const d = (id: string, price = 1) => ({ id, price });
const json = (...items: object[]) => JSON.stringify(items);
const ids = (raw: string | null) => (JSON.parse(raw ?? "[]") as { id: string }[]).map((x) => x.id).sort();

/** One server, and devices whose localStorage is swapped in while they run. */
function world() {
  const docs = new Map<string, string>();
  const status: Record<string, string> = { u1: "aprobado", u2: "aprobado" };
  const requests: string[] = [];

  function device() {
    const net = { offline: false };
    let disk: [string, string][] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (net.offline) throw new TypeError("Failed to fetch");
      const url = new URL(String(input));
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, string>) : {};
      if (url.pathname.startsWith("/auth/v1/")) {
        const id = body.email ?? body.refresh_token;
        return Response.json({ access_token: id, refresh_token: id, expires_in: 3600, user: { id } });
      }
      const user = headers.Authorization!.replace("Bearer ", "");
      if (url.pathname.endsWith("app_usuarios")) {
        return Response.json([{ user_id: user, email: user, estado: status[user], es_admin: false }]);
      }
      requests.push(init?.method ?? "GET");
      if (init?.method === "POST") {
        docs.set(`${body.user_id}/${body.clave}`, body.valor!);
        return new Response(null, { status: 201 });
      }
      const id = `${user}/${url.searchParams.get("clave")!.slice(3)}`;
      if (init?.method === "DELETE") {
        docs.delete(id);
        return new Response(null, { status: 204 });
      }
      return Response.json(docs.has(id) ? [{ valor: docs.get(id) }] : []);
    }) as unknown as typeof fetch;

    const boot = () => {
      const session = createSupabaseSession({ url: "https://db.example", publishableKey: "k" }, fetchImpl);
      const adapter = withAccount(session, createDemoAdapter().storage!);
      return { storage: adapter.storage!, account: adapter.account! };
    };
    let app: ReturnType<typeof boot> | undefined;
    /** Run with this device's storage in place. */
    const use = async <T>(task: (app: ReturnType<typeof boot>) => Promise<T>): Promise<T> => {
      localStorage.clear();
      for (const [k, v] of disk) localStorage.setItem(k, v);
      app ??= boot();
      try {
        return await task(app);
      } finally {
        disk = safeStorage.keys("").map((k) => [k, localStorage.getItem(k)!]);
      }
    };
    return { net, use, restart: () => (app = undefined) };
  }
  return { docs, status, requests, device };
}

beforeEach(() => {
  localStorage.clear();
  vi.useRealTimers();
});

/** Past the window in which a server copy is not read again. */
const later = () => vi.setSystemTime(Date.now() + 10_000);

describe("synced storage", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  it("leaves everything on the device while signed out or pending", async () => {
    const { docs, status, device } = world();
    status.u1 = "pendiente";
    const pc = device();
    await pc.use(async ({ storage, account }) => {
      await storage.set(KEY, json(d("a")));
      await account.signIn("u1", "x");
      await storage.set(KEY, json(d("a"), d("b")));
      expect(ids(localStorage.getItem(KEY))).toEqual(["a", "b"]);
    });
    expect(docs.size).toBe(0);
  });

  it("moves the device's drawings to the account and shows them on another device", async () => {
    const { device } = world();
    const [pc, phone] = [device(), device()];
    await pc.use(async ({ storage, account }) => {
      await storage.set(KEY, json(d("a")));
      await account.signIn("u1", "x");
      expect(ids(await storage.get(KEY))).toEqual(["a"]);
      expect(localStorage.getItem(KEY)).toBeNull();
    });
    await phone.use(async ({ storage, account }) => {
      await storage.set(KEY, json(d("p")));
      await account.signIn("u1", "x");
      expect(ids(await storage.get(KEY))).toEqual(["a", "p"]);
    });
    later();
    await pc.use(async ({ storage, account }) => {
      expect(ids(await storage.get(KEY))).toEqual(["a", "p"]);
      await account.signOut();
      expect(await storage.get(KEY)).toBeNull();
      await account.signIn("u2", "x");
      expect(await storage.get(KEY)).toBeNull();
    });
  });

  it("keeps edits made offline and merges them with another device's", async () => {
    const { device } = world();
    const [pc, phone] = [device(), device()];
    await pc.use(async ({ storage, account }) => {
      await account.signIn("u1", "x");
      await storage.set(KEY, json(d("a"), d("b")));
    });
    await phone.use(async ({ storage, account }) => {
      await account.signIn("u1", "x");
      expect(ids(await storage.get(KEY))).toEqual(["a", "b"]);
      phone.net.offline = true;
      await storage.set(KEY, json(d("a"), d("phone")));
      expect(ids(await storage.get(KEY))).toEqual(["a", "phone"]);
      expect(await account.hasUnsyncedChanges!()).toBe(true);
    });
    later();
    await pc.use(async ({ storage }) => {
      await storage.get(KEY);
      await storage.set(KEY, json(d("a", 2), d("b"), d("pc")));
    });
    phone.net.offline = false;
    phone.restart();
    later();
    await phone.use(async ({ storage, account }) => {
      const list = await storage.get(KEY);
      expect(ids(list)).toEqual(["a", "pc", "phone"]);
      expect(JSON.parse(list!)).toContainEqual(d("a", 2));
      expect(await account.hasUnsyncedChanges!()).toBe(false);
    });
    later();
    expect(ids(await pc.use(async ({ storage }) => storage.get(KEY)))).toEqual(["a", "pc", "phone"]);
  });

  it("does not mistake an unreachable server for an empty document", async () => {
    const pc = world().device();
    await pc.use(async ({ storage, account }) => {
      await account.signIn("u1", "x");
      pc.net.offline = true;
      await expect(storage.get("oc_settings")).rejects.toThrow();
    });
  });

  it("never overwrites server drawings it has not read", async () => {
    const { docs, device } = world();
    docs.set(`u1/${KEY}`, json(d("server")));
    const pc = device();
    await pc.use(async ({ storage, account }) => {
      await account.signIn("u1", "x");
      await storage.set(KEY, json(d("new")));
    });
    expect(ids(docs.get(`u1/${KEY}`)!)).toEqual(["new", "server"]);
  });

  it("loses nothing when edits arrive while one is uploading", async () => {
    const { docs, device } = world();
    const pc = device();
    await pc.use(async ({ storage, account }) => {
      await account.signIn("u1", "x");
      await Promise.all([1, 2, 3].map((n) => storage.set(KEY, json(...Array.from({ length: n }, (_, i) => d(`${i}`))))));
      expect(await account.hasUnsyncedChanges!()).toBe(false);
    });
    expect(ids(docs.get(`u1/${KEY}`)!)).toEqual(["0", "1", "2"]);
  });

  it("keeps other keys on the device and removes synced ones everywhere", async () => {
    const { docs, requests, device } = world();
    await device().use(async ({ storage, account }) => {
      await account.signIn("u1", "x");
      await storage.set("oc_journal_entries", "[]");
      expect(localStorage.getItem("oc_journal_entries")).toBe("[]");
      expect(requests).toEqual([]);
      await storage.set("oc_settings", "{}");
      expect(docs.get("u1/oc_settings")).toBe("{}");
      await storage.remove("oc_settings");
      expect(await storage.get("oc_settings")).toBeNull();
    });
  });
});

describe("mergeItems", () => {
  const base = json(d("same"), d("mineGone"), d("theirsGone"), d("editedGone"), d("both"));
  it("combines edits and deletions from both sides", () => {
    const mine = json(d("same"), d("theirsGone"), d("editedGone", 5), d("both", 2), d("new1"));
    const theirs = json(d("same"), d("mineGone"), d("both", 3), d("new2"));
    const merged = JSON.parse(mergeItems(base, mine, theirs)) as { id: string; price: number }[];
    expect(merged.map((x) => x.id).sort()).toEqual(["both", "editedGone", "new1", "new2", "same"]);
    expect(merged.find((x) => x.id === "both")!.price).toBe(2);
  });
});
