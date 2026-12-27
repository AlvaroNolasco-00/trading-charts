import { CircleUser } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { useAccount, useAccountRequests } from "../../hooks/useAccount.ts";
import { cn } from "../../lib/utils.ts";

const AccountDialog = lazy(() => import("./AccountDialog.tsx"));

/** Opens the account dialog. Renders nothing when the adapter has no accounts. */
export function AccountButton() {
  const { service, account } = useAccount();
  const { data: requests = [] } = useAccountRequests();
  const [open, setOpen] = useState(false);
  if (!service) return null;

  const label = account.status === "signed-out" ? "Sign in" : `Account: ${account.email ?? ""}`;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title={label}
        aria-label={requests.length > 0 ? `${label}, ${requests.length} waiting for approval` : label}
        className={cn(
          "relative flex items-center gap-1 px-2 py-1 rounded text-xs shrink-0 hover:bg-secondary",
          account.status === "approved" ? "text-primary" : "text-muted-foreground",
        )}
      >
        <CircleUser className="h-3.5 w-3.5" />
        {account.status === "signed-out" && <span>Sign in</span>}
        {requests.length > 0 && (
          <span className="absolute right-0.5 top-0.5 h-2 w-2 rounded-full bg-red-500" aria-hidden="true" />
        )}
      </button>
      {open && (
        <Suspense fallback={null}>
          <AccountDialog service={service} account={account} onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </>
  );
}
