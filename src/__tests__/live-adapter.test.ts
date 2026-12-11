import { describe, expect, it, vi } from "vitest";
import { chooseAdapter } from "../adapterChoice.ts";
import { pickLiveSource, type Probe } from "../liveAdapter.ts";

const up: Probe = async () => true;
const down: Probe = async () => false;
const throws: Probe = async () => {
  throw new TypeError("Failed to fetch");
};
/** Never settles on its own; resolves false once aborted, like fetch does. */
const hangs: Probe = (signal) =>
  new Promise((resolve) => signal.addEventListener("abort", () => resolve(false)));

describe("pickLiveSource", () => {
  it("prefers Binance when it answers", async () => {
    const probeHyperliquid = vi.fn(up);
    await expect(pickLiveSource({ probeBinance: up, probeHyperliquid })).resolves.toBe("binance");
    expect(probeHyperliquid).not.toHaveBeenCalled();
  });

  it("falls back to Hyperliquid when Binance is blocked or unreachable", async () => {
    await expect(pickLiveSource({ probeBinance: down, probeHyperliquid: up })).resolves.toBe("hyperliquid");
    await expect(pickLiveSource({ probeBinance: throws, probeHyperliquid: up })).resolves.toBe("hyperliquid");
  });

  it("falls back to the demo when both are down", async () => {
    await expect(pickLiveSource({ probeBinance: throws, probeHyperliquid: down })).resolves.toBe("demo");
  });

  it("gives up on a probe that hangs past the timeout", async () => {
    vi.useFakeTimers();
    try {
      const picked = pickLiveSource({ probeBinance: hangs, probeHyperliquid: hangs, timeoutMs: 100 });
      await vi.advanceTimersByTimeAsync(250);
      await expect(picked).resolves.toBe("demo");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("chooseAdapter", () => {
  it("accepts live", () => {
    expect(chooseAdapter({ VITE_ADAPTER: "live" })).toBe("live");
    expect(chooseAdapter({ VITE_ADAPTER: " LIVE " })).toBe("live");
  });

  it("keeps the existing choices", () => {
    expect(chooseAdapter({ VITE_ADAPTER: "binance" })).toBe("binance");
    expect(chooseAdapter({})).toBe("demo");
    expect(chooseAdapter({ VITE_HL_BUILDER_ADDRESS: "0xabc" })).toBe("hyperliquid");
  });
});
