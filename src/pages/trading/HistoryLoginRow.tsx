import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "../../services/api.ts";

const FIELD = "rounded border border-border bg-card px-2 py-1 text-base md:text-xs";

/**
 * Sign-in for longer stock history. It sits in the symbol list because that is
 * reachable on a phone. Renders nothing when the data source has no sign-in.
 */
export function HistoryLoginRow() {
  const login = api.getHistoryLogin();
  const queryClient = useQueryClient();
  const [signedIn, setSignedIn] = useState(false);
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    void login?.isSignedIn().then(setSignedIn);
  }, [login]);

  if (!login) return null;

  const run = (action: Promise<void>, next: boolean) => {
    setBusy(true);
    setError("");
    action
      .then(async () => {
        setSignedIn(next);
        setOpen(false);
        setPassword("");
        await queryClient.invalidateQueries({ queryKey: ["candles"] });
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not sign in."))
      .finally(() => setBusy(false));
  };

  return (
    <div className="shrink-0 border-t border-border px-3 py-2 text-xs">
      <button onClick={() => setOpen((v) => !v)} className="text-muted-foreground hover:text-foreground">
        Longer stock history{signedIn ? ": on" : ""}
      </button>
      {open && signedIn && (
        <button onClick={() => run(login.signOut(), false)} className="mt-2 block underline text-muted-foreground">
          Sign out
        </button>
      )}
      {open && !signedIn && (
        <form
          className="mt-2 flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (email.trim() && password) run(login.signIn(email.trim(), password), true);
          }}
        >
          <input
            type="email"
            autoComplete="username"
            aria-label="Email"
            placeholder="Email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={FIELD}
          />
          <input
            type="password"
            autoComplete="current-password"
            aria-label="Password"
            placeholder="Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={FIELD}
          />
          <button type="submit" disabled={busy} className="rounded bg-secondary px-2 py-1">
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>
      )}
      {error && <p role="alert" className="mt-2 text-red-400">{error}</p>}
    </div>
  );
}
