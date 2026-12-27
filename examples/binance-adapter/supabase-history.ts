import type { Candle } from "../../src/services/schemas.ts";
import type { SupabaseSession } from "./supabase-session.ts";

/**
 * Stock history kept in your own Supabase project, for hosts that cannot ship
 * the files of `pnpm run fetch:history`. Rows live in a `velas` table that only
 * approved accounts can read.
 */

export interface HistoryRange {
  limit: number;
  /** Exclusive upper bound, epoch ms. */
  toMs: number;
  fromMs?: number;
}

interface Row {
  ts: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export function createSupabaseHistory(session: SupabaseSession) {
  return {
    /** Whether the signed-in account may read the history. */
    isAvailable: session.isApproved,

    /** Bars before `toMs`, oldest first; empty when signed out. */
    load: async (symbol: string, timeframe: string, range: HistoryRange): Promise<Candle[]> => {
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
      const response = await session.request(`/rest/v1/velas?${params.toString()}`);
      const rows = response ? ((await response.json()) as Row[]) : [];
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
