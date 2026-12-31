import type { Symbol } from "../schemas.ts";

/**
 * Demo instruments. These mirror the Binance markets whose real historical OHLC
 * is bundled under ./data (see scripts/fetch-demo-data.mjs). Quoted in USD.
 */
function instrument(name: string, displayName: string, tickSize: number, category: string): Symbol {
  return {
    id: name,
    name,
    displayName,
    category,
    contractSize: 1,
    tickSize,
    tickValue: tickSize,
    marginPercent: 1,
    maxLeverage: 100,
    commission: 0,
    swapLong: 0,
    swapShort: 0,
    tradingHoursStart: null,
    tradingHoursEnd: null,
    isActive: true,
  };
}

function crypto(name: string, displayName: string, tickSize: number): Symbol {
  return instrument(name, displayName, tickSize, "CRYPTO");
}

export const DEMO_SYMBOLS: Symbol[] = [
  crypto("BTCUSD", "Bitcoin", 0.01),
  crypto("ETHUSD", "Ethereum", 0.01),
  crypto("SOLUSD", "Solana", 0.01),
  crypto("BNBUSD", "BNB", 0.01),
  crypto("XRPUSD", "XRP", 0.0001),
  crypto("ADAUSD", "Cardano", 0.0001),
  crypto("AVAXUSD", "Avalanche", 0.001),
  crypto("DOTUSD", "Polkadot", 0.001),
  crypto("LTCUSD", "Litecoin", 0.01),
  crypto("QNTUSD", "Quant", 0.01),
  crypto("RUNEUSD", "THORChain", 0.001),
  crypto("HBARUSD", "Hedera", 0.00001),
  // Binance TradFi perpetuals: gold, and ETFs tracking the S&P 500 / Nasdaq-100.
  instrument("XAUUSD", "Gold", 0.01, "COMMODITIES"),
  // Gold-backed token on Binance spot, with a longer history than the perpetual.
  instrument("PAXGUSD", "PAX Gold", 0.01, "COMMODITIES"),
  instrument("SPY", "S&P 500 ETF", 0.01, "INDICES"),
  instrument("QQQ", "Nasdaq-100 ETF", 0.01, "INDICES"),
  instrument("NVDA", "NVIDIA", 0.01, "STOCKS"),
  instrument("GOOGL", "Alphabet (Google)", 0.01, "STOCKS"),
  instrument("EBAY", "eBay", 0.01, "STOCKS"),
  instrument("MELI", "MercadoLibre", 0.01, "STOCKS"),
  instrument("ORCL", "Oracle", 0.01, "STOCKS"),
  instrument("ANT", "Anthropic", 0.01, "STOCKS"),
  // Binance Alpha: Ondo tokenized NVIDIA (NVDAon).
  instrument("NVDAONUSD", "NVIDIA (Ondo)", 0.01, "STOCKS"),
];

export const DEMO_SYMBOL_NAMES = DEMO_SYMBOLS.map((s) => s.name);

export function getDemoSymbol(name: string): Symbol | undefined {
  return DEMO_SYMBOLS.find((s) => s.name === name);
}
