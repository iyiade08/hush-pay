"use client";

/**
 * Ops in the classic panel: every named account with its XLM balance, Top up
 * for each, and the funding log. The space's setup created the accounts. Ops
 * signs through custody like everyone else, so when Ops is marked "requires
 * approval" a top-up waits for Approve.
 */

import { useState } from "react";
import { ACCOUNT_NAMES, ACCOUNTS, type AccountName } from "@/lib/institution/custody";
import { DEFAULT_TOP_UP_XLM } from "@/lib/institution/space";
import { errMsg } from "@/lib/err";
import { Addr } from "../../addr";
import { ErrorBox } from "../../error-box";
import { TxLink } from "../../tx-link";
import { useCustodyView, useInstitution, useSpaceView } from "../state";
import { BTN, Named, RoleName, SectionTitle, fmtWhole, fmtXlm } from "../ui";

type Funded = Exclude<AccountName, "ops">;

export function OpsClassic() {
  const { space } = useInstitution();
  const view = useSpaceView(space);
  const custody = useCustodyView(space);
  const [amount, setAmount] = useState(DEFAULT_TOP_UP_XLM.toString());
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const busy = !!view.busy;
  const topUp = /^\d+$/.test(amount.trim()) ? BigInt(amount.trim()) : null;

  const act = (fn: () => Promise<void>) => {
    setError(null);
    fn().catch((e) => setError(errMsg(e)));
  };

  const refresh = async () => {
    setRefreshing(true);
    setError(null);
    try {
      await space.refresh();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="space-y-6">
      <section>
        <SectionTitle
          right={
            <button type="button" className={BTN} onClick={refresh} disabled={refreshing}>
              {refreshing ? "Refreshing…" : "Refresh"}
            </button>
          }
        >
          Accounts
        </SectionTitle>
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-[11px] uppercase tracking-wide text-neutral-600">
              <th className="pb-1.5 font-medium">Account</th>
              <th className="pb-1.5 font-medium">Address</th>
              <th className="pb-1.5 text-right font-medium">XLM</th>
              <th className="pb-1.5" />
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-900">
            {ACCOUNT_NAMES.map((n) => {
              const address = custody.accounts[n].address;
              const bal = view.balances[n];
              const onLedger = bal !== undefined && bal !== null;
              return (
                <tr key={n}>
                  <td className="py-2 pr-3">
                    <RoleName name={n} />
                  </td>
                  <td className="py-2 pr-3 text-xs">
                    {address ? <Addr value={address} className="text-neutral-400" /> : <span className="text-neutral-700">—</span>}
                  </td>
                  <td className="py-2 pr-3 text-right font-mono text-xs tabular-nums text-neutral-300">
                    {onLedger ? fmtXlm(bal) : bal === null ? <span className="text-neutral-600">not on ledger</span> : ""}
                  </td>
                  <td className="py-2 text-right">
                    {n === "ops" ? (
                      <span className="text-[11px] text-neutral-600">funded by friendbot</span>
                    ) : onLedger ? (
                      <button
                        type="button"
                        className={BTN}
                        disabled={busy || topUp === null || topUp <= 0n}
                        onClick={() => act(() => space.topUp(n as Funded, topUp!))}
                      >
                        Top up
                      </button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <label className="mt-3 flex items-center justify-end gap-2 text-xs text-neutral-500">
          Top-up amount
          <input
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            inputMode="numeric"
            className="w-24 rounded border border-neutral-800 bg-neutral-950 px-2 py-1 text-right font-mono text-neutral-200 focus:border-neutral-600 focus:outline-none"
          />
          XLM
        </label>
        {error && (
          <ErrorBox size="sm" className="mt-3">
            {error}
          </ErrorBox>
        )}
      </section>

      <section>
        <SectionTitle>Funding log</SectionTitle>
        {view.record.funding.length === 0 ? (
          <p className="text-xs text-neutral-600">Nothing funded yet.</p>
        ) : (
          <ul className="space-y-1">
            {[...view.record.funding].reverse().map((f, i) => (
              <li key={i} className="flex items-center gap-3 text-xs">
                <span className="w-16 text-neutral-500">{f.kind}</span>
                <span className="flex-1 text-neutral-300">
                  <Named text={f.to.map((t) => `${ACCOUNTS[t.name].label} ${fmtWhole(t.xlm)} XLM`).join(", ")} />
                </span>
                {f.hash && <TxLink hash={f.hash} variant="button" />}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
