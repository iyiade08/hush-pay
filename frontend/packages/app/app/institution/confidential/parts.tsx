"use client";

/** Small pieces the confidential panels share. */

import { useState } from "react";
import { errMsg } from "@/lib/err";
import { useInstitution } from "../state";
import { BTN, Tip } from "../ui";

/** A yes/no fact: green when on, struck through when off, dim while unknown. */
export function Chip({ on, title, children }: { on: boolean | undefined; title?: string; children: React.ReactNode }) {
  const cls =
    on === undefined
      ? "border-neutral-800 text-neutral-600"
      : on
        ? "border-emerald-600/40 text-emerald-300"
        : "border-neutral-700 text-neutral-500";
  const chip = (
    <span className={`whitespace-nowrap rounded border px-1.5 py-0.5 font-mono text-[10px] ${cls}`}>
      {on ? "✓ " : ""}
      {children}
    </span>
  );
  return title ? <Tip text={title}>{chip}</Tip> : chip;
}

/** Read everything again: both layers, the token's holders and balances. */
export function RefreshButton({ onError }: { onError: (e: string | null) => void }) {
  const { space } = useInstitution();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className={BTN}
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        onError(null);
        try {
          await space.refresh();
        } catch (e) {
          onError(errMsg(e));
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? "Refreshing…" : "Refresh"}
    </button>
  );
}
