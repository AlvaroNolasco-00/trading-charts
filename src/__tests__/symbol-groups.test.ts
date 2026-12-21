import { describe, expect, it } from "vitest";
import { groupSymbols } from "../lib/symbol-groups";

const shape = (symbols: { name: string; category?: string }[]) =>
  groupSymbols(symbols).map((g) => [g.label, g.symbols.map((s) => s.name)]);

describe("groupSymbols", () => {
  it("orders sections, merges casing and keeps the order inside each one", () => {
    expect(
      shape([
        { name: "XAUUSD", category: "COMMODITIES" },
        { name: "SOLUSD", category: "CRYPTO" },
        { name: "NVDA", category: "STOCKS" },
        { name: "BTC", category: "Crypto" },
      ]),
    ).toEqual([
      ["Crypto", ["SOLUSD", "BTC"]],
      ["Stocks", ["NVDA"]],
      ["Commodities", ["XAUUSD"]],
    ]);
  });

  it("puts unknown categories after the known ones and missing ones last", () => {
    expect(shape([{ name: "A" }, { name: "B", category: "Bonds" }, { name: "C", category: "Forex" }])).toEqual([
      ["Forex", ["C"]],
      ["Bonds", ["B"]],
      ["Other", ["A"]],
    ]);
  });
});
