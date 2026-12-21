"use client";

/**
 * Small pieces shared by the institution space's panels and drawer. Classic
 * is teal, confidential violet, here and in the visual aid; each role has its
 * own color (ROLE), kept off the layers' hues.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { stroopsToXlm, xlmToStroops } from "@/lib/format";
import type { Trustline } from "@/lib/institution/classic";
import { ACCOUNT_NAMES, ACCOUNTS, type AccountName, type RequestStatus } from "@/lib/institution/custody";
import { isRejection } from "@/lib/institution/operations";
import { errMsg } from "@/lib/err";
import { txUrl } from "../tx-link";
import { useInstitution } from "./state";

/** Stroops as XLM with thousands separators: `69399999600n` → "6,939.99996". */
export function fmtXlm(stroops: bigint): string {
  const [whole, frac] = stroopsToXlm(stroops).split(".");
  const neg = whole.startsWith("-");
  const digits = neg ? whole.slice(1) : whole;
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}${grouped}${frac ? `.${frac}` : ""}`;
}

/** Stroops of the asset (7 decimals, like XLM) as grouped units. */
export const fmtAmount = fmtXlm;

/** A positive amount in units, up to 7 decimals, as stroops; null when it is not one. */
export function parseAmount(input: string): bigint | null {
  try {
    const v = xlmToStroops(input);
    return v > 0n ? v : null;
  } catch {
    return null;
  }
}

/**
 * Run a panel's action and keep its error. A rejection (Reject pressed, a
 * Compliance refusal) is left to the tracker, which already shows it.
 */
export function useAction() {
  const [error, setError] = useState<string | null>(null);
  const run = useCallback((fn: () => Promise<unknown>) => {
    setError(null);
    fn().catch((e) => {
      if (!isRejection(e)) setError(errMsg(e));
    });
  }, []);
  return { error, setError, run };
}

/** Whole XLM with thousands separators. */
export function fmtWhole(xlm: bigint | string): string {
  return xlm.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export function fmtTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export const BTN =
  "rounded border border-neutral-700 px-2.5 py-1 text-xs font-medium text-neutral-200 transition-colors hover:border-neutral-500 hover:bg-neutral-900 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-neutral-700 disabled:hover:bg-transparent";

export const BTN_PRIMARY =
  "rounded bg-indigo-500 px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-indigo-400 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-indigo-500";

export const BTN_APPROVE =
  "rounded bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white transition-colors hover:bg-emerald-500";

export const BTN_REJECT =
  "rounded border border-red-800 px-2.5 py-1 text-xs font-medium text-red-300 transition-colors hover:bg-red-950/60";

export const LAYER = {
  classic: {
    label: "Classic",
    border: "border-teal-500/35",
    text: "text-teal-300",
    panel: "bg-teal-500/[0.07]",
    head: "bg-teal-500/[0.14]",
    about: "The public ledger: anyone reading it sees every party and every amount.",
  },
  confidential: {
    label: "Confidential",
    border: "border-violet-500/35",
    text: "text-violet-300",
    panel: "bg-violet-500/[0.08]",
    head: "bg-violet-500/[0.15]",
    about:
      "The permissioned confidential token: balances and transfer amounts are hidden on the ledger. Each holder opens its own; Compliance opens all of them with its audit key.",
  },
} as const;

/** The classic layer's mark, on its panel and in the feed: anyone can read it. */
export function EyeIcon({ className }: { className: string }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth={1.8}>
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" strokeLinejoin="round" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

/** The confidential layer's mark, on its panel and in the feed: amounts are hidden. */
export function LockIcon({ className }: { className: string }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth={1.8}>
      <rect x="4.5" y="10.5" width="15" height="10" rx="2" />
      <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Each role's color: its dot, its name, the role button. The hues stay off
 * teal and violet (the layers); status keeps amber (waiting), emerald (done),
 * red (failed) and indigo (running). Ops, the plumbing, is gray.
 */
export const ROLE: Record<AccountName, { text: string; dot: string; trigger: string }> = {
  ops: { text: "text-neutral-300", dot: "bg-neutral-400", trigger: "!border-neutral-500/70 bg-neutral-500/15 text-neutral-200" },
  issuer: { text: "text-rose-300", dot: "bg-rose-400", trigger: "!border-rose-500/60 bg-rose-500/15 text-rose-200" },
  treasury: { text: "text-lime-300", dot: "bg-lime-400", trigger: "!border-lime-500/60 bg-lime-500/15 text-lime-200" },
  compliance: {
    text: "text-orange-300",
    dot: "bg-orange-400",
    trigger: "!border-orange-500/60 bg-orange-500/15 text-orange-200",
  },
  clientA: { text: "text-sky-300", dot: "bg-sky-400", trigger: "!border-sky-500/60 bg-sky-500/15 text-sky-200" },
  clientB: {
    text: "text-fuchsia-300",
    dot: "bg-fuchsia-400",
    trigger: "!border-fuchsia-500/60 bg-fuchsia-500/15 text-fuchsia-200",
  },
};

export function RoleDot({ name, className = "" }: { name: AccountName; className?: string }) {
  return <span className={`h-2 w-2 shrink-0 rounded-full ${ROLE[name].dot} ${className}`} aria-hidden />;
}

/** A role's name in its color, after its dot. */
export function RoleName({ name, className = "" }: { name: AccountName; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 font-medium ${ROLE[name].text} ${className}`}>
      <RoleDot name={name} />
      {ACCOUNTS[name].label}
    </span>
  );
}

const BY_LABEL = new Map<string, AccountName>(ACCOUNT_NAMES.map((n) => [ACCOUNTS[n].label, n]));
const LABELS = new RegExp(
  `\\b(${[...BY_LABEL.keys()].sort((a, b) => b.length - a.length).join("|")})\\b`,
  "g",
);

/** Text with every role's name in that role's color: titles, feed rows, request summaries. */
export function Named({ text }: { text: string }) {
  const parts = text.split(LABELS);
  return (
    <>
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          <span key={i} className={`font-medium ${ROLE[BY_LABEL.get(p)!].text}`}>
            {p}
          </span>
        ) : (
          p
        ),
      )}
    </>
  );
}

/**
 * A hover (or focus) tooltip around any element. The bubble is portalled to
 * the body with fixed coordinates, so the sticky tracker's overflow and the
 * drawer don't clip it.
 */
export function Tip({ text, children, className = "" }: { text: string; children: React.ReactNode; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const show = () => ref.current && setAnchor(ref.current.getBoundingClientRect());
  const hide = useCallback(() => setAnchor(null), []);
  return (
    <span ref={ref} className={`inline-flex ${className}`} onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide}>
      {children}
      {anchor && <Bubble anchor={anchor} text={text} onGone={hide} />}
    </span>
  );
}

function Bubble({ anchor, text, onGone }: { anchor: DOMRect; text: string; onGone: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const m = 8;
    const left = Math.max(m, Math.min(anchor.left + anchor.width / 2 - el.offsetWidth / 2, window.innerWidth - el.offsetWidth - m));
    const below = anchor.bottom + 6;
    const top = below + el.offsetHeight > window.innerHeight - m ? anchor.top - el.offsetHeight - 6 : below;
    setPos({ top, left });
  }, [anchor]);

  // The anchor moves with the page; the bubble does not.
  useEffect(() => {
    window.addEventListener("scroll", onGone, true);
    return () => window.removeEventListener("scroll", onGone, true);
  }, [onGone]);

  return createPortal(
    <div
      ref={ref}
      role="tooltip"
      style={{ position: "fixed", top: pos?.top ?? 0, left: pos?.left ?? 0, visibility: pos ? "visible" : "hidden" }}
      className="pointer-events-none z-50 max-w-xs rounded border border-neutral-700 bg-neutral-900 px-2.5 py-1.5 text-[11px] leading-snug text-neutral-200 shadow-lg shadow-black/40"
    >
      {text}
    </div>,
    document.body,
  );
}

/** A button that makes `to` the active role. */
export function SwitchTo({ to }: { to: AccountName }) {
  const { setRole } = useInstitution();
  return (
    <button type="button" className={`${BTN} inline-flex items-center gap-1.5`} onClick={() => setRole(to)}>
      Switch to <RoleName name={to} />
    </button>
  );
}

/**
 * What a panel shows before its role can act: one line, the why on hover,
 * and a button to the role that acts first.
 */
export function NotYet({ text, why, to }: { text: string; why?: string; to?: AccountName }) {
  return (
    <div className="space-y-3 text-sm">
      <p className="flex items-center gap-2 text-neutral-300">
        {text}
        {why && <Info text={why} />}
      </p>
      {to && <SwitchTo to={to} />}
    </div>
  );
}

/** An "i" that explains, on hover or focus, what the text around it leaves out. */
export function Info({ text, className = "" }: { text: string; className?: string }) {
  return (
    <Tip text={text} className={className}>
      <span
        role="img"
        tabIndex={0}
        aria-label={text}
        className="inline-flex h-3.5 w-3.5 cursor-help items-center justify-center rounded-full border border-neutral-600 font-serif text-[9px] font-semibold italic leading-none text-neutral-400 transition-colors hover:border-neutral-400 hover:text-neutral-100"
      >
        i
      </span>
    </Tip>
  );
}

const STATUS_CLS: Record<RequestStatus, string> = {
  queued: "border-neutral-700 text-neutral-400",
  pending: "border-amber-500/50 bg-amber-500/10 text-amber-300",
  approved: "border-indigo-500/40 text-indigo-300",
  completed: "border-emerald-500/40 text-emerald-300",
  failed: "border-red-700 text-red-300",
  rejected: "border-red-700 text-red-300",
  interrupted: "border-neutral-700 text-neutral-500",
};

const STATUS_LABEL: Record<RequestStatus, string> = {
  queued: "queued",
  pending: "awaiting approval",
  approved: "signing",
  completed: "completed",
  failed: "failed",
  rejected: "rejected",
  interrupted: "interrupted",
};

export function StatusChip({ status }: { status: RequestStatus }) {
  return (
    <span className={`whitespace-nowrap rounded border px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide ${STATUS_CLS[status]}`}>
      {STATUS_LABEL[status]}
    </span>
  );
}

export function SectionTitle({
  children,
  right,
  info,
}: {
  children: React.ReactNode;
  right?: React.ReactNode;
  /** What the section shows, on hover of an "i" after the title. */
  info?: string;
}) {
  return (
    <div className="mb-2 flex items-center gap-2">
      <h3 className="text-xs font-medium uppercase tracking-wider text-neutral-500">{children}</h3>
      {info && <Info text={info} />}
      <span className="flex-1" />
      {right}
    </div>
  );
}

/**
 * A section whose body stays hidden until asked for. Collapsed, it is one
 * "Show TITLE details" toggle and no title; open, the title returns with a
 * "Hide details" toggle. `right` shows either way.
 */
export function DetailsSection({
  title,
  right,
  children,
}: {
  title: string;
  right?: React.ReactNode;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const toggle = (
    <button
      type="button"
      aria-expanded={open}
      onClick={() => setOpen((o) => !o)}
      className="flex items-center gap-1 text-[11px] text-neutral-500 hover:text-neutral-200"
    >
      {open ? "Hide details" : `Show ${title.toUpperCase()} details`}
      <span aria-hidden className={`inline-block transition-transform ${open ? "rotate-90" : ""}`}>
        ›
      </span>
    </button>
  );
  if (!open) {
    return (
      <section className="flex flex-wrap items-center gap-2">
        {toggle}
        <span className="flex-1" />
        {right}
      </section>
    );
  }
  return (
    <section>
      <SectionTitle
        right={
          <>
            {right}
            {toggle}
          </>
        }
      >
        {title}
      </SectionTitle>
      {children}
    </section>
  );
}

/**
 * One row of an activity list (a `<ul>` of these): striped, lit on hover, and
 * a link to its transaction on stellar.expert, so the row shows no hash. The
 * tints are neutral-500, the one shade light mode does not mirror: it lifts a
 * dark panel and darkens a light one (white would vanish in light mode).
 */
export function TxRow({ hash, children }: { hash: string; children: React.ReactNode }) {
  return (
    <li className="rounded odd:bg-neutral-500/10">
      <a
        href={txUrl(hash)}
        target="_blank"
        rel="noopener noreferrer"
        className="group flex items-center gap-2 rounded px-2 py-1.5 text-xs transition-colors hover:bg-neutral-500/20 focus-visible:outline focus-visible:outline-1 focus-visible:outline-neutral-500"
      >
        <div className="min-w-0 flex-1">{children}</div>
        <Tip text="Open on stellar.expert" className="shrink-0">
          <span className="text-neutral-600 transition-colors group-hover:text-neutral-200" aria-hidden>
            ↗
          </span>
        </Tip>
      </a>
    </li>
  );
}

export const INPUT =
  "rounded border border-neutral-800 bg-neutral-950 px-2 py-1 font-mono text-xs text-neutral-200 focus:border-neutral-600 focus:outline-none";

export const SELECT =
  "rounded border border-neutral-800 bg-neutral-950 px-2 py-1 text-xs text-neutral-200 focus:border-neutral-600 focus:outline-none";

/** An amount field in units, flagged when it does not parse. */
export function AmountInput({
  value,
  onChange,
  unit,
  label,
  width = "w-28",
  autoFocus = false,
}: {
  value: string;
  onChange: (v: string) => void;
  unit: string;
  label?: string;
  width?: string;
  /** Take focus on mount: a form a button just opened. */
  autoFocus?: boolean;
}) {
  const bad = value.trim() !== "" && parseAmount(value) === null;
  return (
    <label className="flex items-center gap-1.5 text-xs text-neutral-500">
      {label}
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoFocus={autoFocus}
        inputMode="decimal"
        aria-invalid={bad}
        className={`${INPUT} ${width} text-right ${bad ? "border-red-700" : ""}`}
      />
      <span className="text-neutral-500">{unit}</span>
    </label>
  );
}

/**
 * A holder's trustline: none, authorized, or frozen (not authorized). Absent
 * (`undefined`) while it has not been read.
 */
export function TrustlineBadge({ tl }: { tl: Trustline | null | undefined }) {
  if (tl === undefined) return <span className="text-[11px] text-neutral-600">…</span>;
  if (tl === null) return <span className="text-[11px] text-neutral-600">no trustline</span>;
  return tl.authorized ? (
    <span className="rounded border border-emerald-600/40 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-emerald-300">
      authorized
    </span>
  ) : (
    <Tip text="The Issuer cleared the trustline's authorization: it can neither send nor receive">
      <span className="rounded border border-red-700/60 bg-red-950/40 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-red-300">
        frozen
      </span>
    </Tip>
  );
}
