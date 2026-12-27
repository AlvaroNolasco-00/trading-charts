import { createDemoAdapter } from "./adapter/demo.ts";
import type { MarketDataSource, OpenChartsAdapter } from "./adapter/types.ts";

/**
 * Live market data with automatic fallback, for `VITE_ADAPTER=live`.
 *
 * Tries Binance first, then Hyperliquid (read-only market data, no wallet),
 * then the bundled demo data. The source is picked once, at load: a visitor in
 * a jurisdiction Binance blocks (HTTP 451) or behind a network that drops it
 * still gets a live chart. Trading and storage stay the bundled demo ones so
 * the rest of the terminal keeps working unchanged.
 *
 * Loaded lazily from Root.tsx, so none of this reaches the demo bundle.
 */

export type LiveSource = "binance" | "hyperliquid" | "demo";

/** A probe resolves true when its source is reachable and usable. */
export type Probe = (signal: AbortSignal) => Promise<boolean>;

export interface PickOptions {
  probeBinance: Probe;
  probeHyperliquid: Probe;
  /** Per probe. */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 4_000;

async function tryProbe(probe: Probe, timeoutMs: number): Promise<boolean> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(false);
    }, timeoutMs);
  });
  try {
    return await Promise.race([probe(controller.signal).catch(() => false), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** First reachable source, in order: Binance, Hyperliquid, demo. */
export async function pickLiveSource(opts: PickOptions): Promise<LiveSource> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (await tryProbe(opts.probeBinance, timeoutMs)) return "binance";
  if (await tryProbe(opts.probeHyperliquid, timeoutMs)) return "hyperliquid";
  return "demo";
}

/** Binance answers 451 to blocked regions; any non-2xx, network or CORS error counts as down. */
export const probeBinance: Probe = async (signal) => {
  const res = await fetch("https://api.binance.com/api/v3/ping", { signal });
  return res.ok;
};

export async function createLiveAdapter(): Promise<OpenChartsAdapter> {
  // Built only if Binance is down. The probe's symbol load warms the same
  // instance the adapter then uses.
  const hlRef: { current: MarketDataSource | null } = { current: null };
  const probeHyperliquid: Probe = async () => {
    const { createHyperliquidMarketData } = await import("./hyperliquid/marketData.ts");
    hlRef.current ??= createHyperliquidMarketData();
    return (await hlRef.current.getSymbols()).length > 0;
  };

  const source = await pickLiveSource({ probeBinance, probeHyperliquid });
  if (source !== "binance") console.warn(`[opencharts] Binance unavailable; live source: ${source}`);

  if (source === "binance") {
    const { createBinancePaperAdapter } = await import("../examples/binance-adapter/binance-adapter.ts");
    return createBinancePaperAdapter();
  }

  const [{ createSupabaseSession, supabaseConfigFromEnv }, { withAccount }] = await Promise.all([
    import("../examples/binance-adapter/supabase-session.ts"),
    import("../examples/binance-adapter/supabase-storage.ts"),
  ]);
  const config = supabaseConfigFromEnv();
  const local = createDemoAdapter();
  const demo = { ...local, ...withAccount(config && createSupabaseSession(config), local.storage!) };
  const hl = hlRef.current;
  if (source === "demo" || !hl) return demo;
  return {
    name: "hyperliquid-data",
    marketData: hl,
    trading: demo.trading,
    storage: demo.storage,
    account: demo.account,
  };
}
