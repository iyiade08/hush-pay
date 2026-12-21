"use client";

/**
 * The institution space's controls, kept out of the way. A floating button at
 * the bottom left shows the active role in its color, with a count of
 * requests waiting for custody approval. Hovering it (or focusing it) unfolds
 * a menu upward holding what a top bar would: home, the space's asset, the six
 * roles with what each does, the active role's address and the keys custody
 * handed it, Custody, and the theme toggle. Picking a role or Custody folds it.
 */

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ACCOUNT_NAMES, ACCOUNTS, type AccountName } from "@/lib/institution/custody";
import { Addr } from "../addr";
import { ShieldMark } from "../nav";
import { ThemeToggle } from "../theme-toggle";
import { useCustodyView, useInstitution, useSpaceView } from "./state";
import { ROLE, RoleDot, RoleName, Tip } from "./ui";

/** How long the menu stays up after the pointer leaves it, to cross small gaps. */
const LINGER_MS = 200;

export function RoleMenu() {
  const { space, role } = useInstitution();
  const pending = useCustodyView(space).pending.length;
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const show = useCallback(() => {
    clearTimeout(timer.current);
    setOpen(true);
  }, []);
  const hide = useCallback((delay = LINGER_MS) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(false), delay);
  }, []);

  useEffect(() => () => clearTimeout(timer.current), []);

  useEffect(() => {
    if (!open) return;
    const onEsc = (e: KeyboardEvent) => e.key === "Escape" && hide(0);
    document.addEventListener("keydown", onEsc);
    return () => document.removeEventListener("keydown", onEsc);
  }, [open, hide]);

  return (
    <div
      className="fixed bottom-4 left-4 z-40"
      onMouseEnter={show}
      onMouseLeave={() => hide()}
      onFocus={show}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) hide(0);
      }}
    >
      {/* Padding, not margin, under the menu: the pointer stays inside while it crosses to the button. */}
      {open && (
        <div className="absolute bottom-full left-0 pb-2">
          <Menu onDone={() => hide(0)} />
        </div>
      )}
      <button
        type="button"
        onClick={show}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Acting as ${ACCOUNTS[role].label}. Space menu`}
        className="rounded-full bg-neutral-950 shadow-lg shadow-black/40"
      >
        <span
          className={`relative flex items-center gap-2 rounded-full border px-3.5 py-2 text-sm font-medium ${ROLE[role].trigger}`}
        >
          <RoleDot name={role} className="h-2.5 w-2.5" />
          {ACCOUNTS[role].label}
          <ChevronUp open={open} />
          {pending > 0 && (
            <span className="absolute -right-1.5 -top-1.5 rounded-full bg-amber-500 px-1.5 text-[10px] font-semibold leading-4 text-neutral-950">
              {pending}
            </span>
          )}
        </span>
      </button>
    </div>
  );
}

function Menu({ onDone }: { onDone: () => void }) {
  const { space, role, setRole, keys, openCustody } = useInstitution();
  const view = useSpaceView(space);
  const custody = useCustodyView(space);
  const pending = custody.pending.length;

  const pick = (n: AccountName) => {
    setRole(n);
    onDone();
  };

  return (
    <div
      role="menu"
      aria-label="Space"
      className="flex max-h-[calc(100vh-6rem)] w-80 max-w-[85vw] flex-col overflow-hidden rounded-lg border border-neutral-800 bg-neutral-950 shadow-2xl shadow-black/50"
    >
      <header className="flex items-center gap-2 border-b border-neutral-800 px-4 py-2.5">
        <Link href="/" className="flex items-center" title="Home">
          <ShieldMark />
        </Link>
        <span className="text-sm font-medium text-neutral-200">Institution</span>
        <span className="rounded border border-neutral-800 px-1.5 py-0.5 font-mono text-[11px] text-neutral-400">
          {view.record.assetCode}
        </span>
      </header>

      <div className="flex-1 space-y-4 overflow-y-auto px-2.5 py-3">
        <ul className="space-y-0.5">
          {ACCOUNT_NAMES.map((n) => (
            <li key={n}>
              <button
                type="button"
                role="menuitemradio"
                aria-checked={n === role}
                onClick={() => pick(n)}
                className={`block w-full rounded border px-3 py-1.5 text-left transition-colors ${
                  n === role ? ROLE[n].trigger : "border-transparent hover:bg-neutral-900"
                }`}
              >
                <span className="flex items-center justify-between gap-2">
                  <RoleName name={n} className="text-sm" />
                  {!custody.accounts[n].address && <span className="text-[10px] text-neutral-600">no account</span>}
                </span>
                <span className="mt-0.5 block pl-3.5 text-[11px] leading-snug text-neutral-500">{ACCOUNTS[n].role}</span>
              </button>
            </li>
          ))}
        </ul>

        <div className="flex flex-wrap items-center gap-2 px-1.5 text-xs">
          {keys ? (
            <Addr value={keys.address} className="text-neutral-300" />
          ) : (
            <span className="text-neutral-600">no account yet</span>
          )}
          {keys?.audit && <KeyChip title="Custody handed this role Compliance's audit key">audit key</KeyChip>}
          {keys && ACCOUNTS[role].keys.includes("confidential") && (
            <KeyChip
              dim={!keys.confidential}
              title={
                keys.confidential
                  ? "Custody derived this holder's sk for the space's token"
                  : "Custody holds this holder's confidential root; sk is derived once the token is deployed"
              }
            >
              sk
            </KeyChip>
          )}
        </div>
      </div>

      <footer className="flex items-center gap-2 border-t border-neutral-800 px-3 py-2.5">
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onDone();
            openCustody();
          }}
          className={`flex flex-1 items-center justify-center gap-1.5 rounded border px-2.5 py-1.5 text-xs font-medium transition-colors ${
            pending > 0
              ? "border-amber-500/60 text-amber-300 hover:border-amber-400"
              : "border-neutral-800 text-neutral-300 hover:border-neutral-600"
          }`}
        >
          Custody
          {pending > 0 && (
            <span className="rounded-full bg-amber-500 px-1.5 text-[10px] font-semibold leading-4 text-neutral-950">
              {pending}
            </span>
          )}
        </button>
        <ThemeToggle />
      </footer>
    </div>
  );
}

function KeyChip({ children, title, dim = false }: { children: React.ReactNode; title: string; dim?: boolean }) {
  return (
    <Tip text={title}>
      <span
        className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${
          dim ? "border-neutral-800 text-neutral-600" : "border-emerald-600/50 text-emerald-300"
        }`}
      >
        {children}
      </span>
    </Tip>
  );
}

function ChevronUp({ open }: { open: boolean }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      className={`h-3.5 w-3.5 opacity-70 transition-transform ${open ? "" : "rotate-180"}`}
      fill="none"
      stroke="currentColor"
      strokeWidth={2.2}
    >
      <path d="M6 15l6-6 6 6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
