"use client";

/**
 * The Issuer in the confidential panel: deploy the token (one transaction
 * through the factory), then its configuration as the chain reports it (shown
 * on request), and the holders: allow each on the allowlist, register Treasury
 * (Treasury registers the clients), freeze and unfreeze in the token, claw back
 * from a frozen holder. Each action is one operation in the tracker.
 */

import { useState } from "react";
import { DEPLOY_ITEMS } from "@/lib/institution/deploy";
import { ACCOUNTS, HOLDERS, type HolderName } from "@/lib/institution/custody";
import { SHARED_VERIFIER } from "@/lib/institution/network";
import { Addr } from "../../addr";
import { ErrorBox } from "../../error-box";
import { useCustodyView, useInstitution, useSpaceView } from "../state";
import {
  AmountInput,
  BTN,
  DetailsSection,
  Info,
  RoleName,
  SELECT,
  SectionTitle,
  Tip,
  fmtAmount,
  parseAmount,
  useAction,
} from "../ui";
import { Chip } from "./parts";

export function IssuerConfidential() {
  const { space } = useInstitution();
  const view = useSpaceView(space);
  const act = useAction();
  const tk = view.token;

  if (!tk.contracts) return <Deploy act={act} />;

  const { contracts: c, config } = tk;
  const code = view.record.assetCode;
  const sac = view.record.contracts.sac;

  return (
    <div className="space-y-6">
      <DetailsSection title="Token">
        <dl className="grid grid-cols-[7.5rem_minmax(0,1fr)] items-baseline gap-x-3 gap-y-2.5 text-sm">
          <dt className="text-xs text-neutral-500">Token</dt>
          <dd className="flex flex-wrap items-center gap-2">
            <Addr value={c.token} className="text-xs text-neutral-300" />
            <Tip text={`Deployed at ledger ${c.deployLedger}`}>
              <span className="text-[11px] text-neutral-500">permissioned</span>
            </Tip>
          </dd>

          <dt className="text-xs text-neutral-500">Underlying</dt>
          <dd className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs text-neutral-200">{code}</span>
            <span className="text-[11px] text-neutral-500">through its SAC</span>
            {sac && <Addr value={sac} className="text-xs text-neutral-400" />}
          </dd>

          <dt className="flex items-center gap-1.5 text-xs text-neutral-500">
            In the token
            <Info text="The token's balance on the SAC, which anyone can read: deposits not yet withdrawn or clawed back. Who holds how much of it is hidden." />
          </dt>
          <dd>
            <span className="font-mono text-xs tabular-nums text-neutral-200">
              {tk.pool === null ? "…" : `${fmtAmount(tk.pool)} ${code}`}
            </span>
          </dd>

          <dt className="text-xs text-neutral-500">Policy</dt>
          <dd className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-neutral-300">allowlist</span>
            <Addr value={c.allowlist} className="text-xs text-neutral-400" />
            {config && (
              <Chip on={config.sacPassthrough} title="Every operation also checks the holder's trustline on the SAC">
                SAC passthrough
              </Chip>
            )}
          </dd>

          <dt className="flex items-center gap-1.5 text-xs text-neutral-500">
            Auditor
            <Info text="Compliance's audit key, registered in the space's auditor registry. Every account in the token is bound to it at registration." />
          </dt>
          <dd className="flex flex-wrap items-center gap-2">
            <RoleName name="compliance" className="text-xs" />
            <span className="text-[11px] text-neutral-500">id {config?.auditorId ?? 0}</span>
            <Addr value={c.auditorRegistry} className="text-xs text-neutral-400" />
          </dd>

          <dt className="flex items-center gap-1.5 text-xs text-neutral-500">
            Approver
            <Info text="Signs off every deposit and transfer: it decrypts the amount and checks the recipient's cap." />
          </dt>
          <dd className="flex flex-wrap items-center gap-2">
            {config?.approver ? (
              <>
                <RoleName name="compliance" className="text-xs" />
                <Addr value={config.approver} className="text-xs text-neutral-400" />
              </>
            ) : (
              <span className="text-xs text-neutral-300">{config ? "none" : "…"}</span>
            )}
          </dd>

          <dt className="text-xs text-neutral-500">Issuer&apos;s roles</dt>
          <dd className="flex flex-wrap items-center gap-1.5">
            {(["freezer", "clawback", "config_manager"] as const).map((r) => (
              <Chip key={r} on={config ? config.issuerRoles.includes(r) : undefined}>
                {r}
              </Chip>
            ))}
          </dd>

          <dt className="flex items-center gap-1.5 text-xs text-neutral-500">
            Verifier
            <Info text="The demo's verifier, shared by every token it deploys" />
          </dt>
          <dd className="flex flex-wrap items-center gap-2">
            <Addr value={SHARED_VERIFIER} className="text-xs text-neutral-400" />
          </dd>
        </dl>
      </DetailsSection>
      {tk.error && <ErrorBox size="sm">{tk.error}</ErrorBox>}

      <Holders act={act} />

      <ClawBack act={act} />

      {act.error && <ErrorBox size="sm">{act.error}</ErrorBox>}
    </div>
  );
}

function Deploy({ act }: { act: ReturnType<typeof useAction> }) {
  const { space } = useInstitution();
  const view = useSpaceView(space);
  const custody = useCustodyView(space);
  const tk = view.token;
  const code = view.record.assetCode;
  const sac = view.record.contracts.sac;
  const ready = !!sac && !!custody.accounts.compliance.address;
  // Set before the transaction is sent; cleared once its result is recorded.
  const unsettled = !!tk.deploying?.token;

  return (
    <div className="space-y-4 text-sm">
      <p className="text-neutral-300">No confidential token yet.</p>
      <details className="group text-xs text-neutral-500">
        <summary className="cursor-pointer select-none hover:text-neutral-300">
          One transaction from the Issuer, through the factory
        </summary>
        <ol className="mt-1.5 list-decimal space-y-0.5 pl-5 marker:text-neutral-600">
          {DEPLOY_ITEMS.map((it) => (
            <li key={it}>{it}</li>
          ))}
        </ol>
      </details>
      {unsettled && (
        <p className="rounded border border-amber-700/50 bg-amber-950/30 px-2.5 py-1.5 text-[11px] text-amber-200">
          An earlier deploy was sent but its result never came back. Deploying again keeps the token if it landed.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Tip
          text={`The permissioned confidential token wraps ${code} through its SAC. Amounts and balances are hidden on the ledger; Compliance decrypts all of them and approves every deposit and transfer.`}
        >
          <button
            type="button"
            className={BTN}
            disabled={!!view.busy || !ready}
            onClick={() => act.run(() => space.token.deploy())}
          >
            {unsettled ? "Resume the deploy" : "Deploy the token"}
          </button>
        </Tip>
        {!sac && <span className="text-[11px] text-neutral-500">Deploy the {code} SAC first, in the classic panel.</span>}
      </div>
      {act.error && <ErrorBox size="sm">{act.error}</ErrorBox>}
    </div>
  );
}

function Holders({ act }: { act: ReturnType<typeof useAction> }) {
  const { space } = useInstitution();
  const view = useSpaceView(space);
  const custody = useCustodyView(space);
  const tk = view.token;
  const busy = !!view.busy;

  const action = (n: HolderName) => {
    const st = tk.holders[n];
    if (!st) return null;
    if (!st.allowed) {
      return (
        <Tip text="The token refuses anyone not on the allowlist, so Allow comes before registration.">
          <button type="button" className={BTN} disabled={busy} onClick={() => act.run(() => space.token.allow(n))}>
            Allow
          </button>
        </Tip>
      );
    }
    if (!st.registered) {
      if (n !== "treasury") {
        return (
          <span className="inline-flex items-center gap-1 text-[11px] text-neutral-600">
            <RoleName name="treasury" /> registers it
          </span>
        );
      }
      const tl = view.asset.trustlines[n];
      return (
        <Tip text={tl?.authorized ? "Proof built with Treasury's sk; Treasury's key signs" : "Onboard Treasury first"}>
          <button
            type="button"
            className={BTN}
            disabled={busy || !tl?.authorized}
            onClick={() => act.run(() => space.token.register(n))}
          >
            Register
          </button>
        </Tip>
      );
    }
    return (
      <Tip
        text={
          st.frozen
            ? "Let the holder use the token again"
            : `The token refuses every operation that names ${ACCOUNTS[n].label}; its trustline is untouched. A trustline freeze (classic panel) stops it in both layers, since the token checks the SAC.`
        }
      >
        <button
          type="button"
          className={BTN}
          disabled={busy}
          onClick={() => act.run(() => space.token.setFrozen(n, !st.frozen))}
        >
          {st.frozen ? "Unfreeze in token" : "Freeze in token"}
        </button>
      </Tip>
    );
  };

  return (
    <section>
      <SectionTitle>Holders</SectionTitle>
      <table className="w-full text-sm">
        <tbody className="divide-y divide-neutral-900">
          {HOLDERS.map((n) => {
            const address = custody.accounts[n].address;
            const st = address ? tk.holders[n] : undefined;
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
                  {!address ? (
                    <span className="text-[11px] text-neutral-600">not onboarded</span>
                  ) : !st ? (
                    <span className="text-[11px] text-neutral-600">…</span>
                  ) : (
                    <Chip on={st.allowed}>{st.allowed ? "allowed" : "not allowed"}</Chip>
                  )}
                </td>
                <td className="py-2 pr-3">
                  {st &&
                    (st.frozen ? (
                      <span className="rounded border border-red-700/60 bg-red-950/40 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-red-300">
                        frozen in token
                      </span>
                    ) : (
                      <Chip on={st.registered}>{st.registered ? "registered" : "not registered"}</Chip>
                    ))}
                </td>
                <td className="py-2 text-right">{action(n)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

/**
 * Claw back from a holder frozen in the token. The Issuer cannot see the
 * balance it asks for: Compliance checks the amount against it, builds the
 * proof, and the Issuer submits it.
 */
function ClawBack({ act }: { act: ReturnType<typeof useAction> }) {
  const { space } = useInstitution();
  const view = useSpaceView(space);
  const tk = view.token;
  const code = view.record.assetCode;
  const [who, setWho] = useState<HolderName>("clientA");
  const [amount, setAmount] = useState("100");
  const amt = parseAmount(amount);
  const st = tk.holders[who];
  const label = ACCOUNTS[who].label;

  return (
    <section>
      <SectionTitle>Claw back in the token</SectionTitle>
      <div className="flex flex-wrap items-center gap-2">
        <AmountInput value={amount} onChange={setAmount} unit={code} />
        <span className="text-xs text-neutral-500">from</span>
        <select value={who} onChange={(e) => setWho(e.target.value as HolderName)} className={SELECT}>
          {HOLDERS.map((n) => (
            <option key={n} value={n}>
              {ACCOUNTS[n].label}
            </option>
          ))}
        </select>
        <Tip
          text={`The Issuer cannot see ${label}'s balance: Compliance checks the amount against it, builds the proof, and the Issuer submits it. The amount goes to the Issuer and is burned, and it is public; what is left stays hidden.`}
        >
          <button
            type="button"
            className={BTN}
            disabled={!!view.busy || amt === null || !st?.registered || !st.frozen}
            onClick={() => act.run(() => space.token.clawback(who, amt!))}
          >
            Claw back
          </button>
        </Tip>
      </div>
      {(!st || !st.registered || !st.frozen) && (
        <p className="mt-1.5 text-[11px] leading-snug text-neutral-500">
          {!st
            ? `${label} is not onboarded yet.`
            : !st.registered
              ? `${label} is not registered in the token.`
              : `Freeze ${label} in the token first, so its balance cannot move before the proof lands.`}
        </p>
      )}
    </section>
  );
}
