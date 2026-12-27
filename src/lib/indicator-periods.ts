import { useSyncExternalStore } from "react";
import { safeStorage } from "./safe-storage.ts";

/**
 * User-edited indicator periods, keyed by indicator type (e.g. "EMA" -> 10).
 *
 * A tiny external store so the toolbar menu (which edits) and the chart
 * (which renders) share one value without threading props through the
 * terminal context. Persisted in localStorage.
 */

const STORAGE_KEY = "indicatorPeriods";
const MIN_PERIOD = 1;
const MAX_PERIOD = 1000;

type Periods = Readonly<Record<string, number>>;

function load(): Periods {
  const raw = safeStorage.getJSON<unknown>(STORAGE_KEY, {});
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === "number" && Number.isInteger(v) && v >= MIN_PERIOD && v <= MAX_PERIOD) {
      out[k] = v;
    }
  }
  return out;
}

let periods: Periods = load();
const listeners = new Set<() => void>();

export function subscribeIndicatorPeriods(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): Periods {
  return periods;
}

/** Clamp and round a user-typed period; null when it is not a usable number. */
export function normalizePeriod(value: number): number | null {
  if (!Number.isFinite(value)) return null;
  return Math.min(MAX_PERIOD, Math.max(MIN_PERIOD, Math.round(value)));
}

export function setIndicatorPeriod(type: string, value: number): void {
  const period = normalizePeriod(value);
  if (period == null || periods[type] === period) return;
  periods = { ...periods, [type]: period };
  safeStorage.setJSON(STORAGE_KEY, periods);
  for (const l of listeners) l();
}

export function getIndicatorPeriods(): Periods {
  return periods;
}

/** Replace every override, e.g. with the ones kept in the user's account. */
export function replaceIndicatorPeriods(next: unknown): void {
  safeStorage.setJSON(STORAGE_KEY, next);
  periods = load();
  for (const l of listeners) l();
}

/** All overrides; a type missing here uses its registry default. */
export function useIndicatorPeriods(): Periods {
  return useSyncExternalStore(subscribeIndicatorPeriods, getSnapshot);
}
