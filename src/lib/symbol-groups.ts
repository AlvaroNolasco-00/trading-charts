/** Section order in symbol lists; categories not named here follow, A to Z. */
const ORDER = ["Crypto", "Stocks", "Indices", "Commodities", "Forex"];

export interface SymbolGroup<T> {
  label: string;
  symbols: T[];
}

/**
 * Split symbols into labelled sections by category. Adapters differ in casing
 * ("CRYPTO", "Crypto"), so it is ignored. Order within a section is kept.
 */
export function groupSymbols<T extends { category?: string; assetClass?: string }>(
  symbols: readonly T[],
): SymbolGroup<T>[] {
  const groups = new Map<string, T[]>();
  for (const s of symbols) {
    const raw = (s.category || s.assetClass || "Other").trim().toLowerCase();
    const label = raw.charAt(0).toUpperCase() + raw.slice(1);
    const group = groups.get(label);
    if (group) group.push(s);
    else groups.set(label, [s]);
  }
  const rank = (label: string) => {
    if (label === "Other") return ORDER.length + 1;
    const at = ORDER.indexOf(label);
    return at === -1 ? ORDER.length : at;
  };
  return [...groups]
    .map(([label, members]) => ({ label, symbols: members }))
    .sort((a, b) => rank(a.label) - rank(b.label) || a.label.localeCompare(b.label));
}
