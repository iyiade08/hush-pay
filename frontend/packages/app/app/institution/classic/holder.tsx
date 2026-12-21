"use client";

/**
 * Treasury or a client in the classic panel: its balance on the trustline and
 * whether the Issuer has it frozen, a payment (Treasury pays a client, a
 * client pays the other), and its own rows of the asset's feed. Before the
 * Issuer onboards it, a pointer to the Issuer.
 */

import { useState } from "react";
import { STROOPS_PER_XLM } from "@/lib/format";
import { ACCOUNTS, CLIENTS, type HolderName } from "@/lib/institution/custody";
import { ErrorBox } from "../../error-box";
import { useCustodyView, useInstitution, useSpaceView } from "../state";
import {
  AmountInput,
  BTN,
  NotYet,
  RoleName,
  SELECT,
  SectionTitle,
  Tip,
  TrustlineBadge,
  fmtAmount,
  fmtWhole,
  parseAmount,
  useAction,
} from "../ui";
import { FeedList } from "./feed";

export function HolderClassic({ name }: { name: HolderName }) {
  const { space } = useInstitution();
  const view = useSpaceView(space);
  const custody = useCustodyView(space);
  const act = useAction();
  const recipients: HolderName[] = name === "treasury" ? [...CLIENTS] : CLIENTS.filter((c) => c !== name);
  const [to, setTo] = useState<HolderName>(recipients[0]);
  const [amount, setAmount] = useState(name === "treasury" ? "300" : "50");

  const code = view.record.assetCode;
  const label = ACCOUNTS[name].label;
  const address = custody.accounts[name].address;
  const tl = view.asset.trustlines[name];
  const busy = !!view.busy;

  if (!address || tl === null) {
    return (
      <NotYet
        text={`${label} ${address ? `has no ${code} trustline` : "is not onboarded"} yet.`}
        why={`The Issuer onboards it in one transaction: ${label} opens its trustline, the Issuer authorizes it.`}
        to="issuer"
      />
    );
  }
  if (tl === undefined) return <p className="text-sm text-neutral-600">Reading the ledger…</p>;

  const amt = parseAmount(amount);
  const toTl = view.asset.trustlines[to];
  const xlm = view.balances[name];
  const mine = view.asset.feed.events.filter((e) => e.from === address || e.to === address);

  return (
    <div className="space-y-6">
      <section>
        <SectionTitle>Balance</SectionTitle>
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="font-mono text-2xl tabular-nums text-neutral-100">{fmtAmount(tl.balance)}</span>
          <span className="text-sm text-neutral-400">{code}</span>
          <TrustlineBadge tl={tl} />
          <span className="flex-1" />
          {/* Whole XLM, cut not rounded: 999.887 shows 999. */}
          {xlm != null && (
            <span className="text-[11px] text-neutral-500">{fmtWhole(xlm / STROOPS_PER_XLM)} XLM for fees</span>
          )}
        </div>
      </section>

      <section>
        <SectionTitle>Pay</SectionTitle>
        <div className="flex flex-wrap items-center gap-2">
          <AmountInput value={amount} onChange={setAmount} unit={code} />
          <span className="text-xs text-neutral-500">to</span>
          {recipients.length > 1 ? (
            <select value={to} onChange={(e) => setTo(e.target.value as HolderName)} className={SELECT}>
              {recipients.map((r) => (
                <option key={r} value={r}>
                  {ACCOUNTS[r].label}
                </option>
              ))}
            </select>
          ) : (
            <RoleName name={to} className="text-xs" />
          )}
          <Tip text="A classic payment: anyone reading the ledger sees both parties and the amount">
            <button
              type="button"
              className={BTN}
              disabled={busy || amt === null || amt > tl.balance || !toTl}
              onClick={() => act.run(() => space.asset.pay(name, to, amt!))}
            >
              Pay
            </button>
          </Tip>
        </div>
        {(!toTl || (amt !== null && amt > tl.balance)) && (
          <p className="mt-1.5 text-[11px] leading-snug text-neutral-500">
            {!toTl ? `${ACCOUNTS[to].label} is not onboarded yet.` : `More than ${label} holds.`}
          </p>
        )}
      </section>

      <section>
        <SectionTitle>Activity</SectionTitle>
        <FeedList events={mine} limit={10} empty={`Nothing involving ${label} yet.`} />
      </section>

      {act.error && <ErrorBox size="sm">{act.error}</ErrorBox>}
    </div>
  );
}
