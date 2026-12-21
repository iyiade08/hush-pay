"use client";

/**
 * Treasury or a client in the confidential panel: its balances as only it
 * can read them (from its `sk`, replayed from the token's events in this
 * page), with Merge beside them, and a button group of Deposit, Transfer and
 * Withdraw: the active one's form shows below it, and until one is picked the
 * account's state picks it. Treasury also registers the clients. Before the
 * holder is registered, who has to act first.
 *
 * Deposits and transfers wait for Compliance too: a self-deposit passes by
 * rule, a transfer after Compliance decrypts it and checks the cap.
 */

import { useEffect, useId, useState } from "react";
import { ACCOUNTS, CLIENTS, type AccountName, type HolderName } from "@/lib/institution/custody";
import type { HolderBalance } from "@/lib/institution/token";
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
  fmtAmount,
  parseAmount,
  useAction,
} from "../ui";
import { Chip, RefreshButton } from "./parts";

export function HolderConfidential({ name }: { name: HolderName }) {
  const { space } = useInstitution();
  const view = useSpaceView(space);
  const custody = useCustodyView(space);
  const act = useAction();
  const tk = view.token;
  const label = ACCOUNTS[name].label;
  const address = custody.accounts[name].address;
  const st = tk.holders[name];

  if (!tk.contracts) return <NotYet text="The Issuer has not deployed the confidential token yet." to="issuer" />;
  if (!address || view.asset.trustlines[name] === null) {
    return <NotYet text={`${label} is not onboarded yet.`} why="The Issuer onboards it in the classic panel first." to="issuer" />;
  }

  return (
    <div className="space-y-6">
      {!st ? (
        <p className="text-sm text-neutral-600">Reading the token…</p>
      ) : !st.registered ? (
        <NotRegistered name={name} allowed={st.allowed} />
      ) : (
        <Registered name={name} act={act} />
      )}
      {name === "treasury" && <ClientsInToken act={act} />}
      {act.error && <ErrorBox size="sm">{act.error}</ErrorBox>}
    </div>
  );
}

function NotRegistered({ name, allowed }: { name: HolderName; allowed: boolean }) {
  const label = ACCOUNTS[name].label;
  const registrar: AccountName = name === "treasury" ? "issuer" : "treasury";
  const next: AccountName = allowed ? registrar : "issuer";
  return (
    <NotYet
      text={`${label} has no account in the token yet.`}
      why={`${
        allowed
          ? `It is on the allowlist; ${ACCOUNTS[registrar].label} registers it next.`
          : `The Issuer allows it on the allowlist first, then ${ACCOUNTS[registrar].label} registers it.`
      } Registration proves ${label} holds its key and binds its account to Compliance's audit key.`}
      to={next}
    />
  );
}

function Registered({ name, act }: { name: HolderName; act: ReturnType<typeof useAction> }) {
  const { space } = useInstitution();
  const view = useSpaceView(space);
  const tk = view.token;
  const code = view.record.assetCode;
  const label = ACCOUNTS[name].label;
  const busy = !!view.busy;
  const st = tk.holders[name]!;
  const bal = tk.balances[name];
  const syncing = tk.syncing.includes(name);
  const balError = tk.balanceErrors[name];
  const classic = view.asset.trustlines[name]?.balance ?? 0n;

  const recipients: HolderName[] = name === "treasury" ? [...CLIENTS] : CLIENTS.filter((c) => c !== name);
  const [to, setTo] = useState<HolderName>(recipients[0]!);
  const [dep, setDep] = useState(name === "treasury" ? "5000" : "100");
  const [amount, setAmount] = useState(name === "treasury" ? "500" : "50");
  const [wd, setWd] = useState("100");

  // First visit: read the balances if nothing has yet.
  useEffect(() => {
    if (!bal && !syncing) void space.token.syncBalance(name);
  }, [space, name]); // eslint-disable-line react-hooks/exhaustive-deps

  const depAmt = parseAmount(dep);
  const amt = parseAmount(amount);
  const wdAmt = parseAmount(wd);
  const spendable = bal?.spendable ?? null;
  const toSt = tk.holders[to];

  // One move is active: the one picked (a button, or an edit in its form), else
  // the one the account's state points to. Sending drops the pick, so once the
  // operation lands the group follows the new state, e.g. Deposit to Transfer.
  const [picked, setPicked] = useState<Move | null>(null);
  const canPay = recipients.some((r) => tk.holders[r]?.registered);
  const open = picked ?? suggestedMove(bal, canPay);
  const formId = useId();
  const send = (fn: () => Promise<unknown>) => {
    setPicked(null);
    act.run(fn);
  };
  const tips: Record<Move, string> = {
    deposit: `Classic into the token, to ${label}'s own account: the amount is public. Compliance approves by rule, since ${label}'s total does not change.`,
    transfer:
      "The ledger shows both parties and never the amount. Compliance decrypts it, checks the recipient's cap and approves.",
    withdraw: `Out of the token to ${label}'s own trustline: the amount is public. No approval from Compliance.`,
  };

  return (
    <>
      <section>
        <SectionTitle
          info={`Only ${label} can read these: they are opened in this page with ${label}'s sk, from the token's events; the ledger holds only commitments. Received funds must be merged before they can be spent.`}
        >
          Balances
        </SectionTitle>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <div className="text-[11px] uppercase tracking-wide text-neutral-600">Spendable</div>
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-2xl tabular-nums text-neutral-100">
                {bal ? fmtAmount(bal.spendable) : syncing ? "…" : "—"}
              </span>
              <span className="text-sm text-neutral-400">{code}</span>
            </div>
          </div>
          <div>
            <div className="text-[11px] uppercase tracking-wide text-neutral-600">Received, not merged</div>
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-2xl tabular-nums text-neutral-300">
                {bal ? fmtAmount(bal.receiving) : syncing ? "…" : "—"}
              </span>
              <span className="text-sm text-neutral-500">{code}</span>
              <Tip text="Fold the received balance into the spendable one; no proof" className="ml-1">
                <button
                  type="button"
                  className={BTN}
                  disabled={busy || !bal || bal.receiving === 0n}
                  onClick={() => act.run(() => space.token.merge(name))}
                >
                  Merge
                </button>
              </Tip>
            </div>
          </div>
        </div>
        {(st.frozen || syncing) && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {st.frozen && (
              <span className="rounded border border-red-700/60 bg-red-950/40 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-red-300">
                frozen in token
              </span>
            )}
            {syncing && <span className="text-[11px] text-neutral-500">replaying the token&apos;s events…</span>}
          </div>
        )}
        {/* Refresh shows only here: the way out of a balance that is off or unread. */}
        {(bal?.health === "diverged" || bal?.health === "unverified" || balError) && (
          <div className="mt-2 flex items-start gap-3">
            <div className="min-w-0 flex-1 space-y-2">
              {bal?.health === "diverged" && (
                <p className="text-xs text-red-300">
                  These balances do not match the chain&apos;s commitments: an event was missed. Do not spend until a
                  refresh clears it.
                </p>
              )}
              {bal?.health === "unverified" && (
                <p className="text-xs text-amber-300">
                  Not yet checked against the chain (a busy account or a lagging RPC node). Refresh.
                </p>
              )}
              {balError && <ErrorBox size="sm">{balError}</ErrorBox>}
            </div>
            <RefreshButton onError={act.setError} />
          </div>
        )}
      </section>

      <section>
        {/* One group: a shared border, a divider between buttons, the active move filled. */}
        <div
          role="group"
          aria-label={`${label}'s moves in the token`}
          className="inline-flex divide-x divide-neutral-700 overflow-hidden rounded border border-neutral-700"
        >
          {MOVES.map(({ move, verb }) => (
            <Tip key={move} text={tips[move]}>
              <button
                type="button"
                aria-pressed={open === move}
                aria-controls={open === move ? formId : undefined}
                onClick={() => setPicked(move)}
                className={`px-3.5 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-violet-400 ${
                  open === move ? "bg-violet-500/20 text-violet-100" : "text-neutral-200 hover:bg-neutral-900"
                }`}
              >
                {verb}
              </button>
            </Tip>
          ))}
        </div>

        {open === "deposit" && (
          <MoveForm
            id={formId}
            verb="Deposit"
            ready={!busy && depAmt !== null && depAmt <= classic}
            onSubmit={() => send(() => space.token.deposit(name, depAmt!))}
            onEdit={() => setPicked("deposit")}
            hint={depAmt !== null && depAmt > classic ? `${label} holds ${fmtAmount(classic)} ${code} on its trustline.` : null}
          >
            <AmountInput value={dep} onChange={setDep} unit={code} autoFocus={picked === "deposit"} />
            <span className="text-xs text-neutral-500">from the trustline</span>
          </MoveForm>
        )}

        {open === "transfer" && (
          <MoveForm
            id={formId}
            verb="Transfer"
            ready={!busy && amt !== null && spendable !== null && amt <= spendable && !!toSt?.registered}
            onSubmit={() => send(() => space.token.transfer(name, to, amt!))}
            onEdit={() => setPicked("transfer")}
            hint={
              !toSt?.registered
                ? `${ACCOUNTS[to].label} is not registered in the token yet.`
                : amt !== null && spendable !== null && amt > spendable
                  ? `More than ${label} can spend${bal && bal.receiving > 0n ? "; merge first?" : "."}`
                  : null
            }
          >
            <AmountInput value={amount} onChange={setAmount} unit={code} autoFocus={picked === "transfer"} />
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
          </MoveForm>
        )}

        {open === "withdraw" && (
          <MoveForm
            id={formId}
            verb="Withdraw"
            ready={!busy && wdAmt !== null && spendable !== null && wdAmt <= spendable}
            onSubmit={() => send(() => space.token.withdraw(name, wdAmt!))}
            onEdit={() => setPicked("withdraw")}
            hint={wdAmt !== null && spendable !== null && wdAmt > spendable ? `More than ${label} can spend.` : null}
          >
            <AmountInput value={wd} onChange={setWd} unit={code} autoFocus={picked === "withdraw"} />
            <span className="text-xs text-neutral-500">to the trustline</span>
          </MoveForm>
        )}
      </section>
    </>
  );
}

/** A holder's three moves in the token, each behind its own button. */
type Move = "deposit" | "transfer" | "withdraw";

const MOVES: { move: Move; verb: string }[] = [
  { move: "deposit", verb: "Deposit" },
  { move: "transfer", verb: "Transfer" },
  { move: "withdraw", verb: "Withdraw" },
];

/**
 * The move an account's state points to, before anyone picks one. Spendable
 * funds: Transfer, or Withdraw when no recipient is in the token yet. Received
 * but not merged (a deposit lands there too): Transfer, whose hint says to
 * merge first. Nothing in the token: Deposit. None until the balances are read.
 */
function suggestedMove(bal: HolderBalance | undefined, canPay: boolean): Move | null {
  if (!bal) return null;
  if (bal.spendable > 0n) return canPay ? "transfer" : "withdraw";
  if (bal.receiving > 0n) return "transfer";
  return "deposit";
}

/**
 * The active move's form: its fields, then the button that sends it. Enter in
 * a field sends it too, unless the send button is disabled. An edit in a field
 * pins the move, so a state change does not swap the form mid-entry.
 */
function MoveForm({
  id,
  verb,
  ready,
  onSubmit,
  onEdit,
  hint,
  children,
}: {
  id: string;
  verb: string;
  ready: boolean;
  onSubmit: () => void;
  onEdit: () => void;
  /** Why it cannot be sent, under the fields. */
  hint: string | null;
  children: React.ReactNode;
}) {
  return (
    <form
      id={id}
      onInput={onEdit}
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) onSubmit();
      }}
      className="mt-3 rounded border border-violet-500/25 bg-violet-500/[0.06] p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        {children}
        <button type="submit" className={BTN} disabled={!ready}>
          {verb}
        </button>
      </div>
      {hint && <p className="mt-1.5 text-[11px] leading-snug text-neutral-500">{hint}</p>}
    </form>
  );
}

/** Treasury registers the clients the Issuer has allowed. */
function ClientsInToken({ act }: { act: ReturnType<typeof useAction> }) {
  const { space } = useInstitution();
  const view = useSpaceView(space);
  const custody = useCustodyView(space);
  const tk = view.token;
  const busy = !!view.busy;
  return (
    <section>
      <SectionTitle info="Treasury asks for each client's registration; the proof is built with the client's sk and the client's key signs. The Issuer allows each client first.">
        Clients in the token
      </SectionTitle>
      <ul className="divide-y divide-neutral-900">
        {CLIENTS.map((n) => {
          const st = custody.accounts[n].address ? tk.holders[n] : undefined;
          const tl = view.asset.trustlines[n];
          return (
            <li key={n} className="flex items-center gap-3 py-2 text-sm">
              <RoleName name={n} className="w-20" />
              {!st ? (
                <span className="text-[11px] text-neutral-600">not onboarded</span>
              ) : (
                <>
                  <Chip on={st.allowed}>{st.allowed ? "allowed" : "not allowed"}</Chip>
                  <Chip on={st.registered}>{st.registered ? "registered" : "not registered"}</Chip>
                </>
              )}
              <span className="flex-1" />
              {st && !st.registered && (
                <Tip
                  text={
                    !st.allowed
                      ? "The Issuer allows it first"
                      : `Proof built with ${ACCOUNTS[n].label}'s sk; ${ACCOUNTS[n].label}'s key signs`
                  }
                >
                  <button
                    type="button"
                    className={BTN}
                    disabled={busy || !st.allowed || !tl?.authorized}
                    onClick={() => act.run(() => space.token.register(n))}
                  >
                    Register
                  </button>
                </Tip>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
