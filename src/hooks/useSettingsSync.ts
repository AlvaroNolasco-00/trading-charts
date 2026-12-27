import { useEffect, useState } from "react";
import {
  getIndicatorPeriods,
  replaceIndicatorPeriods,
  subscribeIndicatorPeriods,
} from "../lib/indicator-periods.ts";
import { safeStorage } from "../lib/safe-storage.ts";
import { api } from "../services/api.ts";
import { useAuthStore } from "../services/store.tsx";
import { useAccount } from "./useAccount.ts";
import {
  applyAccentColorFromPrefs,
  CHART_PREFS_UPDATED_EVENT,
  readTraderPrefs,
  type TraderPrefs,
  writeTraderPrefs,
} from "./useTraderPreferences.ts";

const NEWS_KEY = "newsOverlayConfig";
const SAVE_DELAY_MS = 800;

interface Settings {
  prefs: TraderPrefs;
  periods: unknown;
  news: unknown;
}

const demoUserId = () => useAuthStore.getState().user?.id;

/** Keys sorted, so the same settings always give the same text. */
const sorted = (value: object) =>
  Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)));

function readSettings(): string {
  return JSON.stringify({
    prefs: sorted(readTraderPrefs(demoUserId())),
    periods: sorted(getIndicatorPeriods()),
    news: sorted(safeStorage.getJSON<object>(NEWS_KEY, {})),
  } satisfies Settings);
}

function applySettings(raw: string): void {
  const { prefs, periods, news } = JSON.parse(raw) as Settings;
  writeTraderPrefs(prefs, demoUserId());
  applyAccentColorFromPrefs(prefs);
  replaceIndicatorPeriods(periods);
  safeStorage.setJSON(NEWS_KEY, news);
}

/**
 * Keeps the chart settings of an approved account the same on its devices. The
 * account's settings win over the device's; the first device to sign in
 * provides them. Returns a number that changes when new settings were applied.
 */
export function useSettingsSync(): number {
  const { account } = useAccount();
  const owner = account.status === "approved" ? account.id : undefined;
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!owner) return;
    let cancelled = false;
    /** This device's settings when they last matched the account's; null until then, and nothing is saved before. */
    let synced: string | null = null;
    /** What the account was last seen to hold. */
    let remote: string | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const save = () => {
      timer = undefined;
      const current = readSettings();
      if (synced === null || current === synced) return;
      synced = current;
      remote = current;
      void api.accountSettings.save(current);
    };
    const load = async () => {
      // Edits waiting to be saved are newer than what the server has.
      const before = readSettings();
      if (synced !== null && before !== synced) return;
      const stored = await api.accountSettings.load();
      if (cancelled || (synced !== null && (stored === remote || before !== readSettings()))) return;
      if (stored === null) {
        synced = "";
        save();
        return;
      }
      remote = stored;
      if (stored !== before) {
        applySettings(stored);
        synced = readSettings();
        setVersion((v) => v + 1);
      } else {
        synced = stored;
      }
    };
    const tryLoad = () => {
      load().catch((err: unknown) => console.warn("[opencharts] account settings unavailable", err));
    };

    const onChange = () => {
      clearTimeout(timer);
      timer = setTimeout(save, SAVE_DELAY_MS);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") tryLoad();
    };
    tryLoad();
    window.addEventListener(CHART_PREFS_UPDATED_EVENT, onChange);
    document.addEventListener("visibilitychange", onVisible);
    const unsubscribe = subscribeIndicatorPeriods(onChange);
    return () => {
      cancelled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
        save();
      }
      window.removeEventListener(CHART_PREFS_UPDATED_EVENT, onChange);
      document.removeEventListener("visibilitychange", onVisible);
      unsubscribe();
    };
  }, [owner]);

  return version;
}
