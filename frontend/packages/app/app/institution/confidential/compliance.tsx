"use client";

/**
 * Compliance in the confidential panel: what it reads with the audit key and
 * what it decides.
 *
 * - Waiting: the step of the operation in flight that waits for Compliance (a
 *   transfer's approval, a clawback proof), with Approve and Reject, as in
 *   the tracker.
 * - Holders: each one's classic balance, its spendable and received balances
 *   in the token as Compliance opens them, and the total against its cap.
 * - Decisions: Compliance's steps in the operations so far.
 * - Feed: every event of the token, decrypted (`audit-feed.ts`).
 */

import { useState } from "react";
import { capOf } from "@/lib/institution/asset";
import type { AuditLine } from "@/lib/institution/audit-feed";
import { capStanding } from "@/lib/institution/compliance";
import { HOLDERS } from "@/lib/institution/custody";
import { OUTCOME_LABEL, type Operation, type Step } from "@/lib/institution/operations";
import { Addr } from "../../addr";
import { ErrorBox } from "../../error-box";
import { useNamer } from "../classic/feed";
import { useCustodyView, useInstitution, useOperationsView, useSpaceView } from "../state";
import { Decide } from "../tracker";
import { Named, NotYet, RoleName, SectionTitle, Tip, TxRow, fmtAmount, useAction } from "../ui";
import { RefreshButton } from "./parts";

const PAGE = 50;
const DECISIONS = 8;

/** Compliance's own steps: its approval of a deposit or transfer, its check of a clawback. */
const DECISION_KEYS = new Set(["compliance", "decision"]);

export function ComplianceConfidential() {
  const { space } = useInstitution();
  const view = useSpaceView(space);
  const act = useAction();

  if (!view.token.contracts) {
    return (
      <NotYet
        text="The Issuer has not deployed the confidential token yet."
        why="Once it has, Compliance decrypts every amount and balance in it with its audit key and approves each deposit and transfer."
        to="issuer"
      />
    );
  }

  return (
    <div className="space-y-6">
      <Waiting />
      <Holders act={act} />
      <Decisions />
      <Feed />
      {act.error && <ErrorBox size="sm">{act.error}</ErrorBox>}
    </div>
  );
}

function Waiting() {
  const { space } = useInstitution();
  const { current } = useOperationsView(space);
  const step = current?.steps.find((s) => s.lane === "compliance" && s.status === "waiting");
  return (
    <section>
      <SectionTitle info="Each transfer waits here for Compliance's approval once it has decrypted the amount and checked the cap; each clawback, for its check of the balance before it builds the proof.">
        Waiting for Compliance
      </SectionTitle>
      {current && step ? (
        <div className="rounded border border-amber-500/40 bg-amber-500/5 px-3 py-2.5">
          <div className="text-[11px] text-neutral-500">
            <Named text={current.title} />
          </div>
          <div className="mt-0.5 text-sm text-amber-200">{step.title ?? step.label}</div>
          {step.detail && <div className="mt-0.5 text-[11px] text-neutral-400">{step.detail}</div>}
          <div className="mt-2">
            <Decide op={current} step={step} />
          </div>
        </div>
      ) : (
        <p className="text-xs text-neutral-600">Nothing waiting.</p>
      )}
    </section>
  );
}

function Holders({ act }: { act: ReturnType<typeof useAction> }) {
  const { space } = useInstitution();
  const view = useSpaceView(space);
  const custody = useCustodyView(space);
  const tk = view.token;
  const cs = tk.compliance;

  return (
    <section>
      <SectionTitle
        info="Spendable and received are hidden on the ledger; Compliance opens them with its audit key, from the token's events. The cap counts both layers: a transfer that would take the recipient past it is refused. A ? is a balance Compliance cannot open (an event it missed)."
        right={
          <>
            {cs.syncedLedger !== undefined && (
              <span className="text-[11px] text-neutral-600">
                ledger {cs.syncedLedger}
              </span>
            )}
            <RefreshButton onError={act.setError} />
          </>
        }
      >
        Holders · decrypted
      </SectionTitle>
      <table className="w-full text-sm">
        <thead>
          <tr className="text-right text-[11px] uppercase tracking-wide text-neutral-600">
            <th className="pb-1.5 text-left font-medium">Holder</th>
            <th className="pb-1.5 pl-2 font-medium">Classic</th>
            <th className="pb-1.5 pl-2 font-medium">Spendable</th>
            <th className="pb-1.5 pl-2 font-medium">Received</th>
            <th className="pb-1.5 pl-2 font-medium">Total</th>
            <th className="pb-1.5 pl-2 font-medium">Cap</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-neutral-900">
          {HOLDERS.map((n) => {
            const address = custody.accounts[n].address;
            const tl = address ? view.asset.trustlines[n] : null;
            const st = tk.holders[n];
            const audited = cs.audited[n];
            const cap = capOf(view.record, n);
            const s = capStanding(tl?.balance ?? 0n, audited ?? undefined, cap);
            const num = "py-2 pl-2 text-right font-mono text-xs tabular-nums";
            const side = (v: bigint | null | undefined) =>
              !st?.registered ? <span className="text-neutral-700">—</span> : v == null ? "?" : fmtAmount(v);
            return (
              <tr key={n}>
                <td className="py-2 pr-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <RoleName name={n} />
                    {st?.frozen && (
                      <span className="rounded border border-red-700/60 bg-red-950/40 px-1 text-[9px] font-medium uppercase tracking-wide text-red-300">
                        frozen in token
                      </span>
                    )}
                    {s.over && (
                      <Tip text="Over its cap: a transfer to it would be refused. Classic payments are not gated, so the Issuer decides (freeze, claw back).">
                        <span className="rounded border border-red-700/60 bg-red-950/40 px-1 text-[9px] font-medium uppercase tracking-wide text-red-300">
                          over cap
                        </span>
                      </Tip>
                    )}
                  </div>
                  {address && (
                    <div className="pl-3.5">
                      <Addr value={address} className="text-[11px] text-neutral-500" />
                    </div>
                  )}
                </td>
                <td className={`${num} text-neutral-400`}>{tl ? fmtAmount(tl.balance) : ""}</td>
                <td className={`${num} text-violet-200`}>{address && side(audited?.spendable)}</td>
                <td className={`${num} text-violet-200/80`}>{address && side(audited?.receiving)}</td>
                <td className={`${num} ${s.over ? "text-red-300" : "text-neutral-100"}`}>
                  {!address || !tl ? "" : s.total === null ? "?" : fmtAmount(s.total)}
                </td>
                <td className={`${num} text-neutral-500`}>
                  {cap === null ? <span className="font-sans text-neutral-600">no cap</span> : fmtAmount(cap)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {Object.entries(cs.audited).some(([, a]) => a === null) && (
        <p className="mt-2 text-xs text-amber-300">
          Some accounts registered before this browser could read the token&apos;s events (RPC keeps about seven days):
          Compliance does not track them.
        </p>
      )}
      {cs.error && (
        <ErrorBox size="sm" className="mt-2">
          {cs.error}
        </ErrorBox>
      )}
    </section>
  );
}

/** How a Compliance step ended, in words, and its colour. */
function outcomeOf(op: Operation, step: Step): { label: string; cls: string } | null {
  const o = step.approval?.outcome;
  if (step.status === "failed") {
    // Reject pressed, the rule refused, or something else failed while it was open.
    if (o === "rejected") return { label: "rejected", cls: "text-red-300" };
    return { label: op.status === "rejected" ? "refused" : "failed", cls: "text-red-300" };
  }
  if (step.status === "waiting") return { label: "waiting", cls: "text-amber-300" };
  if (o) return { label: OUTCOME_LABEL[o], cls: o === "by-rule" ? "text-neutral-400" : "text-emerald-300" };
  return null;
}

function Decisions() {
  const { space } = useInstitution();
  const { log } = useOperationsView(space);
  const [all, setAll] = useState(false);
  const rows: { op: Operation; step: Step }[] = [];
  for (const op of log) {
    for (const step of op.steps) {
      if (step.lane === "compliance" && DECISION_KEYS.has(step.key) && outcomeOf(op, step)) rows.push({ op, step });
    }
  }
  const shown = all ? rows : rows.slice(0, DECISIONS);
  return (
    <section>
      <SectionTitle>Decisions</SectionTitle>
      {rows.length === 0 ? (
        <p className="text-xs text-neutral-600">None yet.</p>
      ) : (
        <ul className="divide-y divide-neutral-900">
          {shown.map(({ op, step }) => {
            const out = outcomeOf(op, step)!;
            return (
              <li key={`${op.id}:${step.key}`} className="flex items-baseline gap-3 py-1.5 text-xs">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-neutral-500" title={op.title}>
                    <Named text={op.title} />
                  </span>
                  <span className={`block break-words ${step.status === "failed" ? "text-red-300/90" : "text-neutral-200"}`}>
                    {step.status === "failed" ? (step.error ?? step.title) : step.title && <Named text={step.title} />}
                  </span>
                </span>
                <span className={`shrink-0 text-[11px] ${out.cls}`}>{out.label}</span>
              </li>
            );
          })}
        </ul>
      )}
      {rows.length > DECISIONS && (
        <button
          type="button"
          className="mt-2 text-[11px] text-neutral-500 underline decoration-dotted underline-offset-2 hover:text-neutral-200"
          onClick={() => setAll(!all)}
        >
          {all ? "Fewer" : `All ${rows.length}`}
        </button>
      )}
    </section>
  );
}

/** As in the classic feed: calm kinds, so the colors are the parties'; red for what was taken or frozen. */
const KIND: Partial<Record<AuditLine["type"], { label: string; cls: string }>> = {
  register: { label: "Registered", cls: "text-neutral-100" },
  deposit: { label: "Deposit", cls: "text-neutral-100" },
  merge: { label: "Merge", cls: "text-neutral-300" },
  withdraw: { label: "Withdrawal", cls: "text-neutral-100" },
  transfer: { label: "Transfer", cls: "text-neutral-100" },
  clawback: { label: "Clawback", cls: "text-red-300" },
  frozen: { label: "Frozen", cls: "text-red-400" },
  unfrozen: { label: "Unfrozen", cls: "text-neutral-100" },
  recovered: { label: "Recovery", cls: "text-red-300" },
  compliance_config_changed: { label: "Policy config", cls: "text-neutral-400" },
  permissioned_config_changed: { label: "Approver config", cls: "text-neutral-400" },
};

function Feed() {
  const { space } = useInstitution();
  const view = useSpaceView(space);
  const feed = view.token.compliance.feed;
  const name = useNamer();
  const [shown, setShown] = useState(PAGE);
  const lines = [...feed.lines].reverse().slice(0, shown);

  return (
    <section>
      <SectionTitle
        info="The token's events. Anyone can read who took part, and the amounts of deposits, withdrawals and clawbacks. A transfer's amount and every balance are hidden: Compliance opens them with its audit key."
        right={
          feed.scannedTo ? (
            <span className="text-[11px] text-neutral-600">
              ledgers {feed.from}–{feed.scannedTo}
            </span>
          ) : null
        }
      >
        Feed · decrypted
      </SectionTitle>
      {feed.gap && (
        <p className="mb-2 rounded border border-amber-700/50 bg-amber-950/30 px-2.5 py-1.5 text-[11px] text-amber-200">
          Ledgers {feed.gap.from}–{feed.gap.to} left the RPC&apos;s retention (about seven days) before this browser
          read them; their events are missing here.
        </p>
      )}
      {lines.length === 0 ? (
        <p className="text-xs text-neutral-600">{feed.syncing ? "Reading the token's events…" : "No events yet."}</p>
      ) : (
        <ul>
          {lines.map((l) => {
            const k = KIND[l.type] ?? { label: l.type, cls: "text-neutral-400" };
            const parties = l.account
              ? `${name(l.account)}${l.type === "clawback" ? ` → ${l.destination ? `${name(l.destination)}, burned` : "pool"}` : ""}`
              : [l.from, l.to].filter(Boolean).map(name).join(" → ");
            const sender = l.from ?? l.account;
            return (
              <TxRow key={l.id} hash={l.txHash}>
                <div className="flex items-center gap-3">
                  <Tip text={`Ledger ${l.ledger}`} className="w-24 shrink-0">
                    <span className={`font-medium ${k.cls}`}>{k.label}</span>
                  </Tip>
                  <span className="min-w-0 flex-1 truncate text-neutral-300">
                    <Named text={parties} />
                  </span>
                  {l.amount !== undefined && (
                    <span className="flex shrink-0 items-center gap-1.5">
                      <Tip
                        text={
                          l.public
                            ? "In the event for anyone to read"
                            : "Hidden on the ledger; opened with Compliance's audit key"
                        }
                      >
                        <span
                          className={`rounded border px-1 text-[9px] uppercase tracking-wide ${
                            l.public ? "border-neutral-700 text-neutral-500" : "border-violet-500/40 text-violet-300"
                          }`}
                        >
                          {l.public ? "public" : "decrypted"}
                        </span>
                      </Tip>
                      <span className="font-mono tabular-nums text-neutral-100">
                        {l.amount === null ? "does not decrypt" : fmtAmount(l.amount)}
                      </span>
                    </span>
                  )}
                </div>
                {(l.senderBalance !== undefined || l.note) && (
                  <div className="mt-0.5 pl-[calc(6rem+0.75rem)] text-[11px] text-neutral-500">
                    <Named
                      text={
                        l.senderBalance !== undefined && sender
                          ? `${name(sender)} left with ${fmtAmount(l.senderBalance)} spendable (decrypted)`
                          : (l.note ?? "")
                      }
                    />
                  </div>
                )}
              </TxRow>
            );
          })}
        </ul>
      )}
      {feed.lines.length > shown && (
        <button
          type="button"
          className="mt-2 text-[11px] text-neutral-500 underline decoration-dotted underline-offset-2 hover:text-neutral-200"
          onClick={() => setShown(shown + PAGE)}
        >
          Show {Math.min(PAGE, feed.lines.length - shown)} older
        </button>
      )}
      {feed.error && (
        <ErrorBox size="sm" className="mt-2">
          {feed.error}
        </ErrorBox>
      )}
    </section>
  );
}
