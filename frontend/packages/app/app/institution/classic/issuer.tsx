"use client";

/**
 * The Issuer in the classic panel: the asset (its flags, what is on
 * trustlines, its SAC; shown on request), the holders (trustline, balance, cap; onboard, freeze,
 * unfreeze), mint to Treasury, and claw back. Each action is one operation in
 * the tracker, and the Issuer's custody approval comes first unless
 * auto-approve is on.
 */

import { useState } from "react";
import { capOf } from "@/lib/institution/asset";
import { flagsSet } from "@/lib/institution/classic";
import { ACCOUNTS, HOLDERS, isClient, type ClientName, type HolderName } from "@/lib/institution/custody";
import { stroopsToXlm } from "@/lib/format";
import { Addr } from "../../addr";
import { ErrorBox } from "../../error-box";
import { useCustodyView, useInstitution, useSpaceView } from "../state";
import {
  AmountInput,
  BTN,
  DetailsSection,
  INPUT,
  Info,
  RoleName,
  SELECT,
  SectionTitle,
  Tip,
  TrustlineBadge,
  fmtAmount,
  parseAmount,
  useAction,
} from "../ui";

export function IssuerClassic() {
  const { space } = useInstitution();
  const view = useSpaceView(space);
  const custody = useCustodyView(space);
  const act = useAction();
  const [mint, setMint] = useState("10000");
  const [claw, setClaw] = useState("50");
  const [clawFrom, setClawFrom] = useState<HolderName>("clientA");

  const { record, asset: st } = view;
  const code = record.assetCode;
  const busy = !!view.busy;
  const issuer = custody.accounts.issuer.address;

  if (!issuer || view.balances.issuer === null) {
    return <p className="text-sm text-neutral-500">The Issuer&apos;s account is created when the space is set up.</p>;
  }

  const flagsOk = flagsSet(st.flags);
  const onTrustlines = HOLDERS.reduce((sum, n) => sum + (st.trustlines[n]?.balance ?? 0n), 0n);
  const treasuryTl = st.trustlines.treasury;
  const mintAmt = parseAmount(mint);
  const clawAmt = parseAmount(claw);
  const clawTl = st.trustlines[clawFrom];
  const withTrustline = HOLDERS.filter((n) => st.trustlines[n]);

  // The asset's setup steps stay in the header, so hiding the details never
  // hides an action a manual setup still needs.
  const setup = (
    <>
      {st.flags && !flagsOk && (
        <Tip text="The mainnet asset's flags. Set them before the first trustline: each trustline copies the clawback flag when it is opened.">
          <button type="button" className={BTN} disabled={busy} onClick={() => act.run(() => space.asset.setFlags())}>
            Set flags
          </button>
        </Tip>
      )}
      {!record.contracts.sac && (
        <button
          type="button"
          className={BTN}
          disabled={busy || !flagsOk}
          title={flagsOk ? undefined : "Set the flags first"}
          onClick={() => act.run(() => space.asset.deploySac())}
        >
          Deploy the SAC
        </button>
      )}
    </>
  );

  return (
    <div className="space-y-6">
      <DetailsSection title="Asset" right={setup}>
        <dl className="grid grid-cols-[7.5rem_minmax(0,1fr)] items-baseline gap-x-3 gap-y-2.5 text-sm">
          <dt className="text-xs text-neutral-500">Asset</dt>
          <dd className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-neutral-100">{code}</span>
            <span className="text-xs text-neutral-500">issued by</span>
            <Addr value={issuer} className="text-xs text-neutral-400" />
          </dd>

          <dt className="text-xs text-neutral-500">Flags</dt>
          <dd>
            <div className="flex flex-wrap items-center gap-1.5">
              <Flag on={st.flags?.authRequired}>auth required</Flag>
              <Flag on={st.flags?.authRevocable}>auth revocable</Flag>
              <Flag on={st.flags?.authClawbackEnabled}>clawback enabled</Flag>
            </div>
          </dd>

          <dt className="text-xs text-neutral-500">On trustlines</dt>
          <dd className="font-mono text-xs tabular-nums text-neutral-200">
            {fmtAmount(onTrustlines)} {code}
          </dd>

          <dt className="flex items-center gap-1.5 text-xs text-neutral-500">
            SAC
            <Info text={`The asset's contract on Soroban: the confidential token holds ${code} through it.`} />
          </dt>
          <dd>
            {record.contracts.sac ? (
              <Addr value={record.contracts.sac} className="text-xs text-neutral-400" />
            ) : (
              <span className="text-xs text-neutral-600">not deployed</span>
            )}
          </dd>
        </dl>
      </DetailsSection>

      <section>
        <SectionTitle>Holders</SectionTitle>
        <table className="w-full text-sm">
          <tbody className="divide-y divide-neutral-900">
            {HOLDERS.map((n) => {
              const address = custody.accounts[n].address;
              const tl = address ? st.trustlines[n] : null;
              return (
                <tr key={n}>
                  <td className="py-2 pr-3">
                    <RoleName name={n} />
                    {address && (
                      <div className="pl-3.5">
                        <Addr value={address} className="text-[11px] text-neutral-500" />
                      </div>
                    )}
                  </td>
                  <td className="py-2 pr-3">
                    {address ? <TrustlineBadge tl={tl} /> : <span className="text-[11px] text-neutral-600">not onboarded</span>}
                  </td>
                  <td className="py-2 pr-3 text-right font-mono text-xs tabular-nums text-neutral-300">
                    {tl ? fmtAmount(tl.balance) : ""}
                  </td>
                  <td className="py-2 pl-4 pr-3 text-xs">
                    {isClient(n) ? (
                      <CapCell name={n} />
                    ) : (
                      <Tip text={CAP_INFO}>
                        <span tabIndex={0} className="cursor-help text-neutral-600">
                          no cap
                        </span>
                      </Tip>
                    )}
                  </td>
                  <td className="py-2 text-right">
                    {tl === null ? (
                      <Tip
                        text={
                          flagsOk
                            ? `One transaction: ${ACCOUNTS[n].label} opens its trustline, the Issuer authorizes it`
                            : "Set the flags first"
                        }
                      >
                        <button
                          type="button"
                          className={BTN}
                          disabled={busy || !flagsOk}
                          onClick={() => act.run(() => space.asset.onboard(n))}
                        >
                          Onboard
                        </button>
                      </Tip>
                    ) : tl ? (
                      <Tip
                        text={
                          tl.authorized
                            ? `Clear the trustline's authorization: ${ACCOUNTS[n].label} can neither send nor receive ${code}`
                            : "Authorize the trustline again"
                        }
                      >
                        <button
                          type="button"
                          className={BTN}
                          disabled={busy}
                          onClick={() => act.run(() => space.asset.setAuthorized(n, !tl.authorized))}
                        >
                          {tl.authorized ? "Freeze trustline" : "Unfreeze trustline"}
                        </button>
                      </Tip>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <section>
        <SectionTitle>Mint</SectionTitle>
        <div className="flex flex-wrap items-center gap-2">
          <AmountInput value={mint} onChange={setMint} unit={code} />
          <span className="text-xs text-neutral-500">to</span>
          <RoleName name="treasury" className="text-xs" />
          <Tip text="A payment from the Issuer: it creates the asset">
            <button
              type="button"
              className={BTN}
              disabled={busy || mintAmt === null || !treasuryTl}
              onClick={() => act.run(() => space.asset.mint(mintAmt!))}
            >
              Mint
            </button>
          </Tip>
        </div>
        {!treasuryTl && <p className="mt-1.5 text-[11px] text-neutral-500">Onboard Treasury first.</p>}
      </section>

      <section>
        <SectionTitle>Claw back</SectionTitle>
        <div className="flex flex-wrap items-center gap-2">
          <AmountInput value={claw} onChange={setClaw} unit={code} />
          <span className="text-xs text-neutral-500">from</span>
          <select value={clawFrom} onChange={(e) => setClawFrom(e.target.value as HolderName)} className={SELECT}>
            {HOLDERS.map((n) => (
              <option key={n} value={n} disabled={!st.trustlines[n]}>
                {ACCOUNTS[n].label}
              </option>
            ))}
          </select>
          <Tip text="Taken from the trustline and burned. Works on a frozen trustline too">
            <button
              type="button"
              className={BTN}
              disabled={busy || clawAmt === null || !clawTl || clawAmt > clawTl.balance}
              onClick={() => act.run(() => space.asset.clawback(clawFrom, clawAmt!))}
            >
              Claw back
            </button>
          </Tip>
        </div>
        {(!clawTl || (clawAmt !== null && clawAmt > clawTl.balance)) && (
          <p className="mt-1.5 text-[11px] text-neutral-500">
            {!clawTl
              ? withTrustline.length === 0
                ? "Nobody holds a trustline yet."
                : `${ACCOUNTS[clawFrom].label} has no trustline.`
              : `${ACCOUNTS[clawFrom].label} holds ${fmtAmount(clawTl.balance)} ${code}.`}
          </p>
        )}
      </section>

      {act.error && <ErrorBox size="sm">{act.error}</ErrorBox>}
    </div>
  );
}

function Flag({ on, children }: { on: boolean | undefined; children: React.ReactNode }) {
  const cls =
    on === undefined
      ? "border-neutral-800 text-neutral-600"
      : on
        ? "border-emerald-600/40 text-emerald-300"
        : "border-neutral-700 text-neutral-500 line-through decoration-neutral-600";
  return (
    <span className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${cls}`}>
      {on ? "✓ " : ""}
      {children}
    </span>
  );
}

const CAP_INFO =
  "The most a client may hold across both layers. Compliance enforces it on confidential transfers and flags a classic balance over it.";

/**
 * A client's cap: shown, or edited in place. Empty means no cap. The table has
 * no header, so the cell names itself ("cap …") and explains itself on hover.
 */
function CapCell({ name }: { name: ClientName }) {
  const { space } = useInstitution();
  const record = useSpaceView(space).record;
  const cap = capOf(record, name);
  const [editing, setEditing] = useState<string | null>(null);

  if (editing === null) {
    return (
      <span className="flex items-center gap-2">
        <Tip text={CAP_INFO}>
          <span tabIndex={0} className="cursor-help">
            {cap === null ? (
              <span className="text-neutral-600">no cap</span>
            ) : (
              <>
                <span className="text-neutral-500">cap </span>
                <span className="font-mono tabular-nums text-neutral-300">{fmtAmount(cap)}</span>
              </>
            )}
          </span>
        </Tip>
        <button
          type="button"
          className="text-[11px] text-neutral-500 underline decoration-dotted underline-offset-2 hover:text-neutral-200"
          onClick={() => setEditing(cap === null ? "" : stroopsToXlm(cap))}
        >
          edit
        </button>
      </span>
    );
  }
  const value = editing.trim() === "" ? null : parseAmount(editing);
  const ok = editing.trim() === "" || value !== null;
  const save = () => {
    if (!ok) return;
    space.asset.setCap(name, value);
    setEditing(null);
  };
  return (
    <span className="flex items-center gap-1.5">
      <input
        autoFocus
        value={editing}
        onChange={(e) => setEditing(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") save();
          if (e.key === "Escape") setEditing(null);
        }}
        placeholder="no cap"
        inputMode="decimal"
        aria-invalid={!ok}
        className={`${INPUT} w-24 text-right ${ok ? "" : "border-red-700"}`}
      />
      <button type="button" className={BTN} disabled={!ok} onClick={save}>
        Save
      </button>
      <button type="button" className="text-[11px] text-neutral-500 hover:text-neutral-200" onClick={() => setEditing(null)}>
        Cancel
      </button>
    </span>
  );
}
