import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { AccountService, UserAccount } from "../adapter/types.ts";
import { api } from "../services/api.ts";
import type { Symbol } from "../services/schemas.ts";
import { queryKeys } from "../services/queries.ts";
import { useTradingStore } from "../services/store.tsx";

const SIGNED_OUT: UserAccount = { status: "signed-out" };

/** The signed-in account. `service` is null when the adapter has no accounts. */
export function useAccount(): { service: AccountService | null; account: UserAccount } {
  const service = api.getAccountService();
  const [account, setAccount] = useState<UserAccount>(SIGNED_OUT);

  useEffect(() => {
    if (!service) return;
    let cancelled = false;
    let changed = false;
    const unsubscribe = service.subscribe((next) => {
      changed = true;
      setAccount(next);
    });
    service.current().then(
      (known) => {
        // A change announced meanwhile is newer.
        if (!cancelled && !changed) setAccount(known);
      },
      (err: unknown) => console.warn("[opencharts] account unavailable", err),
    );
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [service]);

  return { service, account };
}

/** Requests waiting for an admin; empty for anyone else. */
export function useAccountRequests() {
  const { service, account } = useAccount();
  return useQuery({
    queryKey: [...queryKeys.accountRequests, account.id],
    queryFn: () => service!.listRequests(),
    enabled: !!service && account.status === "approved" && account.isAdmin === true,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
  });
}

/**
 * Keeps the terminal's data in step with the account: an approved one may see
 * more symbols. Mounted once, by TerminalProvider.
 */
export function useAccountData(): void {
  const queryClient = useQueryClient();
  const { service, account } = useAccount();
  // Pending and rejected accounts see what a signed-out visitor sees.
  const access = account.status === "approved" ? (account.id ?? "approved") : "none";
  const previous = useRef(access);

  useEffect(() => {
    if (previous.current === access) return;
    previous.current = access;
    void (async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.market.symbols });
      await queryClient.invalidateQueries({ queryKey: ["candles"] });
      const symbols = queryClient.getQueryData<Symbol[]>(queryKeys.market.symbols);
      const { selectedSymbol, setSelectedSymbol } = useTradingStore.getState();
      // Signing out can remove the symbol on screen.
      if (symbols?.[0] && !symbols.some((s) => s.name === selectedSymbol)) setSelectedSymbol(symbols[0].name);
    })();
  }, [access, queryClient]);

  // An approval happens elsewhere, so ask again when the user comes back.
  useEffect(() => {
    if (!service || account.status === "signed-out") return;
    const onVisible = () => {
      if (document.visibilityState === "visible") service.refresh().catch(() => undefined);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [service, account.status]);
}
