import { ArrowLeftRight, Link2, Link2Off, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { cn } from "../../lib/utils.ts";
import { useChartDrawings } from "../../hooks/useChartDrawings.ts";
import { api } from "../../services/api.ts";
import { useCandles } from "../../services/queries.ts";
import type { PlaceOrderInput, Symbol } from "../../services/schemas.ts";
import { useTradingStore } from "../../services/store.tsx";
import { toast } from "../../services/toast.ts";
import { useTerminal } from "../../terminal/use-terminal.ts";
import { ChartPanel, type ChartHandle } from "./ChartPanel.tsx";
import { SymbolPicker } from "./ChartToolbar.tsx";
import { deepLimitFor, getPipDigits } from "./utils.ts";

/**
 * The second chart of the split (compare) view.
 *
 * It charts its own symbol, chosen from its header, and shares everything else
 * with the main chart: timeframe, indicators, plugins, drawing tool and chart
 * preferences. Candles, live price and drawings are loaded for its own symbol,
 * so it behaves like a full chart rather than a read-only preview.
 */
export function ComparePane({
  symbol,
  onSymbolChange,
  onSwap,
  onClose,
  syncEnabled,
  onToggleSync,
  onChartReady,
}: {
  symbol: string;
  onSymbolChange: (symbol: string) => void;
  /** Swap this chart's symbol with the main chart's. */
  onSwap: () => void;
  onClose: () => void;
  /** Whether panning/zooming either chart moves the other. */
  syncEnabled: boolean;
  onToggleSync: () => void;
  onChartReady: (handle: ChartHandle | null) => void;
}) {
  const {
    symbols,
    isDark,
    timeframe,
    chartPrefs,
    activeIndicators,
    clearIndicators,
    activePlugins,
    togglePlugin,
    drawingTool,
    setDrawingTool,
    activeAccountId,
    account,
    chartPositions,
    chartOrders,
    modifyPositionLevels,
    requestOrderConfirmation,
    submitOrderDirect,
  } = useTerminal();

  const updateTick = useTradingStore((s) => s.updateTick);
  const tick = useTradingStore((s) => s.ticks[symbol]);
  const liveCandle = useTradingStore((s) => s.liveCandleUpdates[`${symbol}:${timeframe}`]);

  // Prime bid/ask on switch, as the main chart does, so the price line shows
  // without waiting for the next tick.
  useEffect(() => {
    let cancelled = false;
    void api
      .getTick(symbol)
      .then((snapshot) => {
        if (cancelled || !snapshot) return;
        updateTick(
          symbol,
          Number(snapshot.bid),
          Number(snapshot.ask),
          typeof snapshot.timestamp === "number" ? snapshot.timestamp : Date.now(),
        );
      })
      .catch(() => {
        // The stream remains authoritative.
      });
    return () => {
      cancelled = true;
    };
  }, [symbol, updateTick]);

  // Candles: small first paint, deeper history a beat later (same as the main chart).
  const chartKey = `${symbol}:${timeframe}`;
  const [deepenedFor, setDeepenedFor] = useState<string | null>(null);
  const candleLimit = deepenedFor === chartKey ? deepLimitFor(timeframe) : 400;
  useEffect(() => {
    const timer = window.setTimeout(() => setDeepenedFor(chartKey), 400);
    return () => window.clearTimeout(timer);
  }, [chartKey]);
  const { data: candles = [] } = useCandles(symbol, timeframe, candleLimit);

  const {
    drawings,
    addDrawing,
    updateDrawing,
    removeDrawing,
    clearDrawings,
    undo: undoDrawing,
    redo: redoDrawing,
  } = useChartDrawings(symbol, timeframe);

  const symbolInfo = symbols.find((s) => s.name === symbol) as Symbol | undefined;
  const pipDigits = useMemo(() => getPipDigits(symbolInfo, symbol), [symbolInfo, symbol]);

  // Context-menu orders for THIS chart's symbol; the terminal's quickOrder
  // always targets the main chart's symbol.
  const quickOrder = useCallback(
    (side: "BUY" | "SELL", type: "LIMIT" | "STOP", price: number) => {
      if (!activeAccountId) {
        toast.warning("No Account", "Select an account before placing orders");
        return;
      }
      const input: PlaceOrderInput = {
        accountId: activeAccountId,
        symbol,
        side,
        type,
        quantity: 1,
        ...(type === "LIMIT" ? { price } : { stopPrice: price }),
      };
      requestOrderConfirmation({ ...input, _submit: () => submitOrderDirect(input) });
    },
    [activeAccountId, symbol, requestOrderConfirmation, submitOrderDirect],
  );

  return (
    <div className="flex flex-col h-full min-w-0">
      <div className="flex items-center gap-1 px-1 h-8 border-b border-border bg-card text-xs shrink-0">
        <SymbolPicker selectedSymbol={symbol} symbols={symbols} onSymbolChange={onSymbolChange} />
        <span className="text-muted-foreground">{timeframe}</span>
        <div className="flex-1" />
        <button
          type="button"
          onClick={onToggleSync}
          aria-pressed={syncEnabled}
          title={
            syncEnabled
              ? "Sync on: panning or zooming one chart moves the other. Click to unlink."
              : "Sync off: the charts move independently. Click to link."
          }
          className={cn(
            "flex items-center gap-1 px-1.5 py-1 rounded",
            syncEnabled ? "bg-primary/20 text-primary" : "hover:bg-secondary text-muted-foreground",
          )}
        >
          {syncEnabled ? <Link2 className="h-3.5 w-3.5" /> : <Link2Off className="h-3.5 w-3.5" />}
          <span className="hidden lg:inline">Sync</span>
        </button>
        <button
          type="button"
          onClick={onSwap}
          title="Swap with the main chart"
          aria-label="Swap charts"
          className="px-1.5 py-1 rounded hover:bg-secondary text-muted-foreground"
        >
          <ArrowLeftRight className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={onClose}
          title="Close compare view"
          aria-label="Close compare view"
          className="px-1.5 py-1 rounded hover:bg-secondary text-muted-foreground"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="flex-1 min-h-0 relative">
        <ChartPanel
          candles={candles}
          selectedSymbol={symbol}
          timeframe={timeframe}
          isDark={isDark}
          activeIndicators={activeIndicators}
          drawingTool={drawingTool}
          drawings={drawings}
          onAddDrawing={addDrawing}
          onUpdateDrawing={updateDrawing}
          onRemoveDrawing={removeDrawing}
          onDrawingComplete={() => setDrawingTool("none")}
          onDrawingToolSelect={setDrawingTool}
          onUndoDrawing={undoDrawing}
          onRedoDrawing={redoDrawing}
          magnetMode={chartPrefs.magnetMode}
          stayInDrawingMode={chartPrefs.stayInDrawingMode}
          positions={chartPositions}
          orders={chartOrders}
          tick={tick}
          liveCandle={liveCandle}
          pipDigits={pipDigits}
          symbolInfo={symbolInfo}
          onModifyPosition={modifyPositionLevels}
          activePlugins={activePlugins}
          onTogglePlugin={togglePlugin}
          accountEquity={account?.equity ?? account?.balance ?? 0}
          accountId={activeAccountId}
          onQuickOrder={quickOrder}
          onClearDrawings={clearDrawings}
          onClearIndicators={clearIndicators}
          onChartReady={onChartReady}
        />
      </div>
    </div>
  );
}
