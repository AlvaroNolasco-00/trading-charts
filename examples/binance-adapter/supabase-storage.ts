import type { OpenChartsAdapter, StorageDriver } from "../../src/adapter/types.ts";
import { safeStorage } from "../../src/lib/safe-storage.ts";
import type { SupabaseSession } from "./supabase-session.ts";

/**
 * Keeps drawings and settings with the signed-in account, in the
 * `app_documentos` table, so they follow it to other devices. Everything else,
 * and everyone who is not approved, stays with the `local` driver.
 *
 * Each account has its own copy on the device. Edits go to the copy first, so
 * they survive without network, and reach the server on the next call or when
 * the connection returns. Until then the copy keeps the version it started from
 * and the upload merges the two, so drawings added on another device are kept.
 */

const DRAWINGS = "oc_drawings_";
const SYNCED = [DRAWINGS, "oc_settings"];
const TIMEOUT_MS = 8_000;
/** A server copy this recent is not read again before saving over it. */
const FRESH_MS = 3_000;

interface Item {
  id: string;
}

const parseItems = (raw: string | null): Item[] => {
  try {
    const parsed: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(parsed) ? (parsed as Item[]) : [];
  } catch {
    return [];
  }
};

/** `mine` and `theirs` both started as `base`; an edit wins over a deletion. */
export function mergeItems(base: string | null, mine: string | null, theirs: string | null): string {
  const byId = (raw: string | null) => new Map(parseItems(raw).map((item) => [item.id, item]));
  const [before, own, other] = [byId(base), byId(mine), byId(theirs)];
  const changed = (item: Item) => JSON.stringify(item) !== JSON.stringify(before.get(item.id));
  const merged = new Map<string, Item>();
  for (const [id, item] of other) {
    const local = own.get(id);
    if (local) merged.set(id, changed(local) ? local : item);
    else if (!before.has(id) || changed(item)) merged.set(id, item);
  }
  for (const [id, item] of own) if (!other.has(id) && changed(item)) merged.set(id, item);
  return JSON.stringify([...merged.values()]);
}

export function createSupabaseStorage(session: SupabaseSession, local: StorageDriver) {
  // Values this browser refuses to store, e.g. in private mode.
  const memory = new Map<string, string>();
  const read = (key: string) => memory.get(key) ?? safeStorage.getItem(key);
  const write = (key: string, value: string) => {
    if (safeStorage.setItem(key, value)) memory.delete(key);
    else memory.set(key, value);
  };
  const drop = (key: string) => {
    memory.delete(key);
    safeStorage.removeItem(key);
  };

  const copyKey = (user: string, key: string) => `oc_u:${user}:doc:${key}`;
  /** Present only while the copy has changes the server lacks; holds what they started from. */
  const baseKey = (user: string, key: string) => `oc_u:${user}:base:${key}`;
  const unsyncedKeys = (user: string) => {
    const prefix = baseKey(user, "");
    const all = [...safeStorage.keys(prefix), ...[...memory.keys()].filter((k) => k.startsWith(prefix))];
    return all.map((k) => k.slice(prefix.length));
  };

  const fetchedAt = new Map<string, number>();

  const download = async (user: string, key: string): Promise<string | null> => {
    const query = new URLSearchParams({ select: "valor", user_id: `eq.${user}`, clave: `eq.${key}` });
    const response = await session.request(`/rest/v1/app_documentos?${query.toString()}`, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response) throw new Error("Signed out");
    const rows = (await response.json()) as { valor: string }[];
    return rows[0]?.valor ?? null;
  };

  const upload = async (user: string, key: string, value: string) => {
    const response = await session.request("/rest/v1/app_documentos?on_conflict=user_id,clave", {
      method: "POST",
      headers: { "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ user_id: user, clave: key, valor: value }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response) throw new Error("Signed out");
  };

  /** Edit the device's copy, remembering what the first unsaved edit started from. */
  const edit = (user: string, key: string, value: string) => {
    if (read(baseKey(user, key)) === null) write(baseKey(user, key), read(copyKey(user, key)) ?? "");
    write(copyKey(user, key), value);
  };

  /** Send unsaved edits, one upload per key at a time. Rejects if the server cannot be reached. */
  const running = new Map<string, Promise<void>>();
  const push = (user: string, key: string): Promise<void> => {
    const id = copyKey(user, key);
    const next = (running.get(id) ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        const base = read(baseKey(user, key));
        const mine = read(id);
        if (base === null || mine === null) return;
        let value = mine;
        if (key.startsWith(DRAWINGS) && Date.now() - (fetchedAt.get(id) ?? 0) > FRESH_MS) {
          value = mergeItems(base, mine, await download(user, key));
        }
        await upload(user, key, value);
        fetchedAt.set(id, Date.now());
        // Edited again while uploading: keep those edits pending.
        if (read(id) === mine) {
          write(id, value);
          drop(baseKey(user, key));
        } else {
          write(baseKey(user, key), mine);
          // The server may now hold items this copy lacks: merge again next time.
          fetchedAt.delete(id);
        }
      });
    running.set(id, next);
    return next;
  };

  /** Drawings made on this device before signing in become the account's. */
  const adoptLocal = (user: string) => {
    for (const key of safeStorage.keys(DRAWINGS)) {
      const own = safeStorage.getItem(key);
      if (parseItems(own).length > 0) edit(user, key, mergeItems("[]", own, read(copyKey(user, key))));
      safeStorage.removeItem(key);
      push(user, key).catch(() => undefined);
    }
  };

  /** The approved account, or null when data stays on the device. */
  const owner = async (key: string): Promise<string | null> => {
    if (!SYNCED.some((prefix) => key.startsWith(prefix))) return null;
    const account = await session.account.current().catch(() => null);
    if (account?.status !== "approved" || !account.id) return null;
    adoptLocal(account.id);
    return account.id;
  };

  const pushAll = async () => {
    const account = await session.account.current().catch(() => null);
    if (account?.status !== "approved" || !account.id) return;
    for (const key of unsyncedKeys(account.id)) await push(account.id, key).catch(() => undefined);
  };
  if (typeof window !== "undefined") window.addEventListener("online", () => void pushAll());
  session.account.subscribe(() => void pushAll());
  void pushAll();

  const storage: StorageDriver = {
    /** Rejects when the server cannot be reached and this device has no copy. */
    get: async (key) => {
      const user = await owner(key);
      if (!user) return local.get(key);
      const id = copyKey(user, key);
      try {
        await push(user, key);
        if (Date.now() - (fetchedAt.get(id) ?? 0) > FRESH_MS) {
          const value = await download(user, key);
          // An edit made meanwhile is newer than what was downloaded.
          if (read(baseKey(user, key)) === null) {
            fetchedAt.set(id, Date.now());
            if (value === null) drop(id);
            else write(id, value);
          }
        }
      } catch (err) {
        if (read(id) === null) throw err;
      }
      return read(id);
    },

    set: async (key, value) => {
      const user = await owner(key);
      if (!user) return local.set(key, value);
      edit(user, key, value);
      // Kept on the device either way; a failed upload is tried again later.
      await push(user, key).catch(() => undefined);
    },

    remove: async (key) => {
      const user = await owner(key);
      if (!user) return local.remove(key);
      const query = new URLSearchParams({ user_id: `eq.${user}`, clave: `eq.${key}` });
      await session.request(`/rest/v1/app_documentos?${query.toString()}`, { method: "DELETE" });
      drop(copyKey(user, key));
      drop(baseKey(user, key));
    },
  };

  return {
    storage,
    /** Whether edits on this device have not reached the server yet. */
    hasUnsyncedChanges: async (): Promise<boolean> => {
      const account = await session.account.current().catch(() => null);
      return !!account?.id && unsyncedKeys(account.id).length > 0;
    },
  };
}

/** The adapter fields for accounts and synced storage; only `local` without a session. */
export function withAccount(
  session: SupabaseSession | undefined,
  local: StorageDriver,
): Pick<OpenChartsAdapter, "account" | "storage"> {
  if (!session) return { storage: local };
  const { storage, hasUnsyncedChanges } = createSupabaseStorage(session, local);
  return { storage, account: { ...session.account, hasUnsyncedChanges } };
}
