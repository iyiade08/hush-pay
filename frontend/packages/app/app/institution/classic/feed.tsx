"use client";

/**
 * The asset's feed as rows: the SAC's events, which carry every classic
 * operation on the asset, named in the space's terms (`describeFeedEvent`).
 * Compliance reads all of it; a holder sees the rows it is a party to. Each
 * row opens its transaction on stellar.expert.
 */

import { useMemo } from "react";
import { describeFeedEvent, type FeedLine } from "@/lib/institution/asset";
import type { SacEvent } from "@/lib/institution/classic";
import { ACCOUNT_NAMES, ACCOUNTS } from "@/lib/institution/custody";
import { truncateMiddle } from "@/lib/format";
import { useCustodyView, useInstitution, useSpaceView } from "../state";
import { EyeIcon, LAYER, LockIcon, Named, Tip, TxRow, fmtAmount } from "../ui";

/** Calm kinds, so a row's colors are its parties' (roles); red marks what was taken away or frozen. */
const TONE: Record<FeedLine["tone"], string> = {
  issue: "text-neutral-100",
  move: "text-neutral-100",
  remove: "text-red-300",
  auth: "text-neutral-100",
  freeze: "text-red-400",
};

const CROSSING = {
  in: "From the ledger into the confidential token: the amount is hidden from here on",
  out: "Out of the confidential token, back onto the ledger",
} as const;

/** A move between the layers, in their panels' marks: the ledger's eye into the token's lock, or back out. */
function Crossing({ dir }: { dir: "in" | "out" }) {
  const eye = (
    <span className={LAYER.classic.text}>
      <EyeIcon className="h-3.5 w-3.5" />
    </span>
  );
  const lock = (
    <span className={LAYER.confidential.text}>
      <LockIcon className="h-3.5 w-3.5" />
    </span>
  );
  return (
    <Tip text={CROSSING[dir]}>
      <span className="inline-flex items-center gap-0.5">
        {dir === "in" ? eye : lock}
        <span className="text-[10px] text-neutral-500" aria-hidden>
          →
        </span>
        {dir === "in" ? lock : eye}
        <span className="sr-only">{CROSSING[dir]}</span>
      </span>
    </Tip>
  );
}

/** An address in the space's words: a named account, the token, or a short form. */
export function useNamer(): (address?: string) => string {
  const { space } = useInstitution();
  const custody = useCustodyView(space);
  const token = useSpaceView(space).record.contracts.token;
  return useMemo(() => {
    const names = new Map<string, string>();
    for (const n of ACCOUNT_NAMES) {
      const a = custody.accounts[n].address;
      if (a) names.set(a, ACCOUNTS[n].label);
    }
    return (a?: string) => (!a ? "—" : (names.get(a) ?? (a === token ? "Token" : truncateMiddle(a, 4, 4))));
  }, [custody.accounts, token]);
}

/** Newest first; `limit` rows at most. */
export function FeedList({ events, limit, empty }: { events: readonly SacEvent[]; limit?: number; empty: string }) {
  const { space } = useInstitution();
  const token = useSpaceView(space).record.contracts.token;
  const name = useNamer();
  const rows = [...events].reverse().slice(0, limit);
  if (rows.length === 0) return <p className="text-xs text-neutral-600">{empty}</p>;
  return (
    <ul>
      {rows.map((ev) => {
        const l = describeFeedEvent(ev, name, token);
        return (
          <TxRow key={ev.id} hash={ev.txHash}>
            {/* Two equal halves: the parties start at the row's center, the kind has the left half. */}
            <div className="grid grid-cols-2 items-center gap-3">
              <span className={`flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 font-medium ${TONE[l.tone]}`}>
                <Tip text={`Ledger ${ev.ledger}`}>
                  <span>{l.kind}</span>
                </Tip>
                {l.crossing && <Crossing dir={l.crossing} />}
              </span>
              <span className="flex min-w-0 items-center gap-3">
                <span className="min-w-0 flex-1 truncate text-neutral-300">
                  <Named text={l.parties} />
                </span>
                <span className="shrink-0 text-right font-mono tabular-nums text-neutral-200">
                  {l.amount !== undefined ? fmtAmount(l.amount) : ""}
                </span>
              </span>
            </div>
          </TxRow>
        );
      })}
    </ul>
  );
}
