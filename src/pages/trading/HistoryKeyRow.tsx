import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "../../services/api.ts";

/**
 * Where the user pastes their own key for longer stock history. It sits in the
 * symbol list because that is reachable on a phone. Renders nothing when the
 * data source takes no key.
 */
export function HistoryKeyRow() {
  const historyKey = api.getHistoryKey();
  const queryClient = useQueryClient();
  const [saved, setSaved] = useState(false);
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    void historyKey?.isSet().then(setSaved);
  }, [historyKey]);

  if (!historyKey) return null;

  const save = (key: string) => {
    setBusy(true);
    setError("");
    historyKey
      .set(key)
      .then(async () => {
        setSaved(key !== "");
        setOpen(false);
        setValue("");
        await queryClient.invalidateQueries({ queryKey: ["candles"] });
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not save the key."))
      .finally(() => setBusy(false));
  };

  return (
    <div className="shrink-0 border-t border-border px-3 py-2 text-xs">
      <button onClick={() => setOpen((v) => !v)} className="text-muted-foreground hover:text-foreground">
        Longer stock history{saved ? ": on" : ""}
      </button>
      {open && (
        <form
          className="mt-2 flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (value.trim()) save(value.trim());
          }}
        >
          <p className="text-muted-foreground">
            Weekly charts, with your own free{" "}
            <a href={historyKey.signupUrl} target="_blank" rel="noreferrer" className="underline">
              {historyKey.provider} key
            </a>
            . It stays on this device.
          </p>
          <div className="flex gap-2">
            <input
              type="password"
              autoComplete="off"
              aria-label={`${historyKey.provider} key`}
              placeholder="API key"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              className="min-w-0 flex-1 rounded border border-border bg-card px-2 py-1 text-base md:text-xs"
            />
            <button type="submit" disabled={busy} className="rounded bg-secondary px-2 py-1">
              {busy ? "Checking…" : "Save"}
            </button>
          </div>
          {saved && (
            <button type="button" onClick={() => save("")} className="self-start underline text-muted-foreground">
              Remove saved key
            </button>
          )}
          {error && <p role="alert" className="text-red-400">{error}</p>}
        </form>
      )}
    </div>
  );
}
