import { useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useEffect, useState } from "react";
import type { AccountService, UserAccount } from "../../adapter/types.ts";
import { useAccountRequests } from "../../hooks/useAccount.ts";
import { queryKeys } from "../../services/queries.ts";

const FIELD = "w-full rounded border border-border bg-background px-3 py-2 text-base md:text-sm";
const PRIMARY = "w-full rounded bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60";
const MIN_PASSWORD = 8;

interface AccountDialogProps {
  service: AccountService;
  account: UserAccount;
  onClose: () => void;
}

const message = (err: unknown) => (err instanceof Error ? err.message : "Something went wrong. Try again.");

export default function AccountDialog({ service, account, onClose }: AccountDialogProps) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const signedOut = account.status === "signed-out";
  return (
    <>
      <div className="fixed inset-0 z-[100] bg-black/50 backdrop-blur-sm" onClick={onClose} />
      <div className="pointer-events-none fixed inset-0 z-[100] flex items-center justify-center p-4">
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Account"
          className="pointer-events-auto flex max-h-full w-full max-w-sm flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xl"
        >
          <div className="flex items-center justify-between border-b border-border px-5 py-3">
            <h3 className="text-sm font-semibold">Account</h3>
            <button
              onClick={onClose}
              aria-label="Close"
              className="-m-2 p-2 text-muted-foreground hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="space-y-4 overflow-y-auto px-5 py-4 text-sm">
            {signedOut ? <SignInForm service={service} /> : <AccountDetails service={service} account={account} />}
          </div>
        </div>
      </div>
    </>
  );
}

function SignInForm({ service }: { service: AccountService }) {
  const [registering, setRegistering] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      await (registering ? service.register(email.trim(), password) : service.signIn(email.trim(), password));
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <input
        type="email"
        required
        autoComplete="username"
        aria-label="Email"
        placeholder="Email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        className={FIELD}
      />
      <input
        type="password"
        required
        minLength={registering ? MIN_PASSWORD : undefined}
        autoComplete={registering ? "new-password" : "current-password"}
        aria-label="Password"
        placeholder={registering ? `Password (${MIN_PASSWORD} characters or more)` : "Password"}
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        className={FIELD}
      />
      {error && (
        <p role="alert" className="text-xs text-red-400">
          {error}
        </p>
      )}
      <button type="submit" disabled={busy} className={PRIMARY}>
        {busy ? "Please wait…" : registering ? "Create account" : "Sign in"}
      </button>
      {registering && (
        <p className="text-xs text-muted-foreground">An administrator approves each new account.</p>
      )}
      <button
        type="button"
        onClick={() => {
          setRegistering((v) => !v);
          setError("");
        }}
        className="text-xs text-muted-foreground underline hover:text-foreground"
      >
        {registering ? "I already have an account" : "Create an account"}
      </button>
    </form>
  );
}

const STATUS_TEXT = {
  pending: "Waiting for approval. Until then the app works as if you were signed out.",
  rejected: "This account was not approved. The app works as if you were signed out.",
};

function AccountDetails({ service, account }: { service: AccountService; account: UserAccount }) {
  const [unsynced, setUnsynced] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void service.hasUnsyncedChanges?.().then((value) => {
      if (!cancelled) setUnsynced(value);
    });
    return () => {
      cancelled = true;
    };
  }, [service]);

  return (
    <>
      <div>
        <p className="break-all font-medium">{account.email}</p>
        {(account.status === "pending" || account.status === "rejected") && (
          <p className="mt-1 text-xs text-muted-foreground">{STATUS_TEXT[account.status]}</p>
        )}
      </div>
      {unsynced && (
        <p role="status" className="text-xs text-amber-400">
          Some changes are only on this device. They are sent when the connection returns.
        </p>
      )}
      {account.isAdmin && account.status === "approved" && <Requests service={service} />}
      <button
        type="button"
        onClick={() => void service.signOut()}
        className="text-xs text-muted-foreground underline hover:text-foreground"
      >
        Sign out
      </button>
    </>
  );
}

function Requests({ service }: { service: AccountService }) {
  const queryClient = useQueryClient();
  const { data: requests, error: loadError } = useAccountRequests();
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");

  const resolve = async (id: string, approve: boolean) => {
    setBusyId(id);
    setError("");
    try {
      await service.resolveRequest(id, approve);
    } catch (err) {
      setError(message(err));
    }
    await queryClient.invalidateQueries({ queryKey: queryKeys.accountRequests });
    setBusyId("");
  };

  const problem = error || (loadError ? message(loadError) : "");
  return (
    <section aria-label="Requests" className="border-t border-border pt-3">
      <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Requests</h4>
      {requests?.length === 0 && <p className="text-xs text-muted-foreground">Nobody is waiting.</p>}
      <ul className="space-y-3">
        {requests?.map((request) => (
          <li key={request.id}>
            <p className="break-all">{request.label}</p>
            <div className="mt-1 flex gap-2">
              <button
                type="button"
                disabled={busyId !== ""}
                aria-label={`Approve ${request.label}`}
                onClick={() => void resolve(request.id, true)}
                className="rounded bg-primary px-3 py-1.5 text-xs text-primary-foreground disabled:opacity-60"
              >
                Approve
              </button>
              <button
                type="button"
                disabled={busyId !== ""}
                aria-label={`Reject ${request.label}`}
                onClick={() => void resolve(request.id, false)}
                className="rounded bg-secondary px-3 py-1.5 text-xs disabled:opacity-60"
              >
                Reject
              </button>
            </div>
          </li>
        ))}
      </ul>
      {problem && (
        <p role="alert" className="mt-2 text-xs text-red-400">
          {problem}
        </p>
      )}
    </section>
  );
}
