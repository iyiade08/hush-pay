"use client";

/**
 * The custody mock, opened from a floating button at the bottom right (or the
 * role menu): requests waiting for approval,
 * the named accounts with the key types custody holds for each (secrets never
 * shown) and whether each needs Approve before custody signs, and the request
 * log. Approve and Reject sit on the tracker's waiting step too; the list
 * here is custody's own queue, which also holds any request made outside an
 * operation. Both work whatever role is selected.
 */

import { useEffect, useState } from "react";
import {
  ACCOUNT_NAMES,
  KEY_LABELS,
  type AccountView,
  type KeyKind,
  type SignatureRequest,
} from "@/lib/institution/custody";
import { truncateMiddle } from "@/lib/format";
import { Addr } from "../addr";
import { useCustodyView, useInstitution, useSpaceView } from "./state";
import { BTN, BTN_APPROVE, BTN_REJECT, Info, Named, RoleName, SectionTitle, StatusChip, Tip } from "./ui";

/**
 * Floats at the bottom right, across from the role button: the auto-approve
 * switch, then Custody with a count of requests waiting for approval.
 */
export function CustodyControls() {
  const { space, openCustody } = useInstitution();
  const { pending: waiting, autoApprove } = useCustodyView(space);
  const pending = waiting.length;
  return (
    <div className="fixed bottom-4 right-4 z-40 flex items-center gap-2">
      <Tip text="Custody signs without waiting, and Compliance approves whenever its rule passes">
        <button
          type="button"
          role="switch"
          aria-checked={autoApprove}
          onClick={() => space.operations.setAutoApprove(!autoApprove)}
          className="flex items-center gap-2 rounded-full border border-neutral-700 bg-neutral-950 px-3.5 py-2 text-sm text-neutral-300 shadow-lg shadow-black/40 transition-colors hover:border-neutral-500"
        >
          auto-approve
          <span
            aria-hidden
            className={`relative h-4 w-7 shrink-0 rounded-full transition-colors ${
              autoApprove ? "bg-amber-500" : "bg-neutral-700"
            }`}
          >
            <span
              className={`absolute left-0.5 top-0.5 h-3 w-3 rounded-full bg-white transition-transform ${
                autoApprove ? "translate-x-3" : ""
              }`}
            />
          </span>
        </button>
      </Tip>
      <CustodyPill pending={pending} onClick={openCustody} />
    </div>
  );
}

function CustodyPill({ pending, onClick }: { pending: number; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={pending > 0 ? `Custody, ${pending} waiting for approval` : "Custody"}
      className="rounded-full bg-neutral-950 shadow-lg shadow-black/40"
    >
      <span
        className={`relative flex items-center rounded-full border px-3.5 py-2 text-sm font-medium transition-colors ${
          pending > 0
            ? "border-amber-500/60 text-amber-300 hover:border-amber-400"
            : "border-neutral-700 text-neutral-200 hover:border-neutral-500"
        }`}
      >
        Custody
        {pending > 0 && (
          <span className="absolute -right-1.5 -top-1.5 rounded-full bg-amber-500 px-1.5 text-[10px] font-semibold leading-4 text-neutral-950">
            {pending}
          </span>
        )}
      </span>
    </button>
  );
}

export function CustodyDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { space, resetSpace } = useInstitution();
  const custody = useCustodyView(space);
  const busy = useSpaceView(space).busy;
  const [confirmReset, setConfirmReset] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onEsc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onEsc);
    return () => document.removeEventListener("keydown", onEsc);
  }, [open, onClose]);

  useEffect(() => {
    if (!confirmReset) return;
    const t = setTimeout(() => setConfirmReset(false), 4000);
    return () => clearTimeout(t);
  }, [confirmReset]);

  if (!open) return null;

  const log = custody.requests.filter((r) => r.status !== "pending");

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <button type="button" aria-label="Close custody" onClick={onClose} className="absolute inset-0 bg-black/40" />
      <aside
        role="dialog"
        aria-label="Custody"
        className="relative flex h-full w-full max-w-lg flex-col border-l border-neutral-800 bg-neutral-950 shadow-2xl shadow-black/50"
      >
        <header className="flex items-center gap-2 border-b border-neutral-800 px-5 py-3">
          <h2 className="text-sm font-semibold">Custody</h2>
          <span className="rounded border border-neutral-700 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-neutral-400">
            mock
          </span>
          <span className="flex-1" />
          <button type="button" onClick={onClose} className="text-neutral-500 hover:text-neutral-200" aria-label="Close">
            ✕
          </button>
        </header>

        <div className="flex-1 space-y-6 overflow-y-auto px-5 py-4">
          <p className="flex items-center gap-2 rounded border border-amber-700/50 bg-amber-950/30 px-2.5 py-2 text-xs text-amber-200">
            <span className="flex-1">A stand-in for a custodian: keys are plain values in this browser, testnet only.</span>
            <Info text="Custody signs on request and, for an account marked “requires approval”, waits for Approve first." />
          </p>

          <section>
            <SectionTitle>Waiting for approval</SectionTitle>
            {custody.pending.length === 0 ? (
              <p className="text-xs text-neutral-600">Nothing waiting.</p>
            ) : (
              <ul className="space-y-2">
                {custody.pending.map((r) => (
                  <PendingRequest key={r.id} r={r} />
                ))}
              </ul>
            )}
          </section>

          <section>
            <SectionTitle>Accounts</SectionTitle>
            <ul className="divide-y divide-neutral-900 rounded border border-neutral-800">
              {ACCOUNT_NAMES.map((n) => (
                <AccountRow
                  key={n}
                  a={custody.accounts[n]}
                  onToggle={(on) => space.custody.setRequiresApproval(n, on)}
                />
              ))}
            </ul>
          </section>

          <section>
            <SectionTitle>Request log</SectionTitle>
            {log.length === 0 ? (
              <p className="text-xs text-neutral-600">No requests yet.</p>
            ) : (
              <ul className="space-y-1.5">
                {log.map((r) => (
                  <LoggedRequest key={r.id} r={r} />
                ))}
              </ul>
            )}
          </section>
        </div>

        <footer className="flex items-center justify-end gap-3 border-t border-neutral-800 px-5 py-3">
          <Tip text="Forgets this space and its keys. Its testnet accounts stay on the ledger, unreachable.">
            <button
              type="button"
              disabled={!!busy}
              onClick={() => (confirmReset ? resetSpace() : setConfirmReset(true))}
              className={
                confirmReset
                  ? "rounded bg-red-700 px-2.5 py-1 text-xs font-medium text-white hover:bg-red-600"
                  : `${BTN} text-red-300`
              }
            >
              {confirmReset ? "Click again to reset" : "Reset space"}
            </button>
          </Tip>
        </footer>
      </aside>
    </div>
  );
}

function PendingRequest({ r }: { r: SignatureRequest }) {
  const { space } = useInstitution();
  return (
    <li className="rounded border border-amber-500/40 bg-amber-500/5 p-3">
      <div className="flex items-center gap-2 text-xs">
        <RoleName name={r.account} />
        <Addr value={r.address} className="text-neutral-500" />
      </div>
      <p className="mt-1.5 text-sm text-neutral-200">
        <Named text={r.summary} />
      </p>
      {r.items.length > 0 && <Items items={r.items} />}
      <div className="mt-2.5 flex gap-2">
        <button type="button" className={BTN_APPROVE} onClick={() => space.custody.approve(r.id)}>
          Approve
        </button>
        <button type="button" className={BTN_REJECT} onClick={() => space.custody.reject(r.id)}>
          Reject
        </button>
      </div>
    </li>
  );
}

function Items({ items }: { items: string[] }) {
  return (
    <ul className="mt-1 space-y-0.5 text-[11px] text-neutral-400">
      {items.map((it, i) => (
        <li key={i} className="font-mono">
          · {it}
        </li>
      ))}
    </ul>
  );
}

const APPROVAL_LABEL = {
  manual: "approved by hand",
  auto: "auto-approved",
  "not-required": "no approval needed",
  "by-rule": "approved by rule",
};

function LoggedRequest({ r }: { r: SignatureRequest }) {
  const sigs = r.signatures.length;
  return (
    <li className="rounded border border-neutral-900 px-3 py-2">
      <div className="flex items-center gap-2 text-xs">
        <RoleName name={r.account} />
        <span className="min-w-0 flex-1 truncate text-neutral-300">
          <Named text={r.summary} />
        </span>
        <StatusChip status={r.status} />
      </div>
      {r.items.length > 0 && <Items items={r.items} />}
      <p className="mt-1 text-[11px] text-neutral-600">
        {r.approval
          ? r.status === "rejected"
            ? "rejected"
            : APPROVAL_LABEL[r.approval]
          : "never decided"}
        {sigs > 0 && ` · ${sigs} signature${sigs > 1 ? "s" : ""} (${r.signatures.join(", ")})`}
      </p>
      {r.error && (
        <p className="mt-1.5 break-words rounded border border-red-800/70 bg-red-950/60 px-2 py-1 text-[11px] leading-snug text-red-200">
          {r.error}
        </p>
      )}
    </li>
  );
}

function AccountRow({ a, onToggle }: { a: AccountView; onToggle: (on: boolean) => void }) {
  return (
    <li className="px-3 py-2.5">
      <div className="flex items-center gap-2">
        <RoleName name={a.name} className="text-sm" />
        {a.address ? (
          <Addr value={a.address} className="text-xs text-neutral-400" />
        ) : (
          <span className="text-xs text-neutral-600">no keys yet</span>
        )}
        <span className="flex-1" />
        <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-neutral-400">
          <input
            type="checkbox"
            checked={a.requiresApproval}
            onChange={(e) => onToggle(e.target.checked)}
            className="h-3.5 w-3.5 accent-amber-500"
          />
          requires approval
        </label>
      </div>
      <ul className="mt-1.5 space-y-0.5">
        {a.keys.map((k) => (
          <KeyLine key={k} kind={k} a={a} />
        ))}
      </ul>
    </li>
  );
}

const MASK = "••••••••";

function KeyLine({ kind, a }: { kind: KeyKind; a: AccountView }) {
  const held = !!a.address;
  let detail: React.ReactNode;
  let tip: string | null = null;
  if (!held) detail = <span className="text-neutral-700">not generated</span>;
  else if (kind === "account") {
    detail = <>S{MASK}</>;
    tip = "The account's secret key. Custody signs with it on request only.";
  } else if (kind === "confidential") {
    detail = <>root {MASK}</>;
    tip = "sk = deriveSk(root, token, account), derived once the token exists";
  } else {
    detail = (
      <>
        K_aud x {truncateMiddle(a.auditPublicX ?? "", 8, 6)} · secret {MASK}
      </>
    );
  }
  return (
    <li className="flex items-center gap-2 text-[11px]">
      <span className="w-36 shrink-0 text-neutral-500">{KEY_LABELS[kind]}</span>
      <span className="min-w-0 font-mono text-neutral-400">{detail}</span>
      {tip && <Info text={tip} />}
    </li>
  );
}
