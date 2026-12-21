"use client";

/**
 * The institution space: a stablecoin as a classic Stellar asset and as a
 * permissioned confidential token, side by side, acted on by six named
 * participants whose keys sit in a custody mock in this page. No wallet, no
 * local services; everything persists in this browser's storage
 * (lib/institution).
 *
 * Hidden unless NEXT_PUBLIC_INSTITUTION=1. The persona top bar hides itself
 * here. Inside a space the tracker is the only thing at the top; the roles
 * and the space's controls unfold from a floating role button (role-menu.tsx),
 * and Custody opens from a floating button across from it.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import type { AccountName } from "@/lib/institution/custody";
import { ACCOUNT_NAMES } from "@/lib/institution/custody";
import { institutionEnabled } from "@/lib/institution/config";
import { browserProvers } from "@/lib/institution/browser-provers";
import { DEFAULT_ASSET_CODE, Space, validAssetCode, type SetupMode } from "@/lib/institution/space";
import { browserKV } from "@/lib/institution/storage";
import { errMsg } from "@/lib/err";
import { ErrorBox } from "../error-box";
import { CustodyControls, CustodyDrawer } from "./custody-drawer";
import { InstitutionBar } from "./header";
import { Panels } from "./panels";
import { RoleMenu } from "./role-menu";
import { AutoSetupBar, ManualSetupHint } from "./setup-bar";
import { InstitutionProvider, useCustodyView, useSpaceView, type InstitutionCtx } from "./state";
import { Tracker } from "./tracker";
import { BTN, BTN_PRIMARY, Info, Tip } from "./ui";

export default function InstitutionPage() {
  if (!institutionEnabled) {
    return (
      <>
        <InstitutionBar />
        <main className="mx-auto max-w-3xl px-5 py-10">
          <h1 className="text-2xl font-semibold tracking-tight">Institution</h1>
          <p className="mt-3 text-sm text-neutral-400">
            This space is off in this build. Set <code>NEXT_PUBLIC_INSTITUTION=1</code> (for example in{" "}
            <code>packages/app/.env.local</code>) and restart the dev server.
          </p>
        </main>
      </>
    );
  }
  return <Institution />;
}

function Institution() {
  // undefined while reading storage (client only), null when there is no space.
  const [space, setSpace] = useState<Space | null | undefined>(undefined);
  const [setupError, setSetupError] = useState<string | null>(null);

  useEffect(() => {
    setSpace(Space.load(browserKV(), { provers: browserProvers() }));
  }, []);

  const runSetUp = useCallback((s: Space) => {
    setSetupError(null);
    s.setUp().catch((e) => setSetupError(errMsg(e)));
  }, []);

  if (space === undefined) return <InstitutionBar />;
  if (space === null) {
    return (
      <CreateSpace
        onCreate={(assetCode, mode) => {
          const s = Space.create(browserKV(), { assetCode, mode }, { provers: browserProvers() });
          setSpace(s);
          runSetUp(s);
        }}
      />
    );
  }
  return (
    <SpaceScreen
      key={space.id}
      space={space}
      setupError={setupError}
      onResume={() => runSetUp(space)}
      onReset={() => {
        space.reset();
        setSetupError(null);
        setSpace(null);
      }}
    />
  );
}

const MODES: { mode: SetupMode; label: string; about: (code: string) => string }[] = [
  {
    mode: "auto",
    label: "Automatic",
    about: (code) =>
      `Ops creates the accounts, then the Issuer sets ${code}'s flags, onboards Treasury and both clients, deploys the SAC and the confidential token, and allows all three in it; Treasury registers. Every approval passes on its own. Minting is left to you.`,
  },
  {
    mode: "manual",
    label: "Manual",
    about: () => "Ops creates the accounts. Everything after that is yours to run, role by role.",
  },
];

function CreateSpace({ onCreate }: { onCreate: (assetCode: string, mode: SetupMode) => void }) {
  const [code, setCode] = useState(DEFAULT_ASSET_CODE);
  const [mode, setMode] = useState<SetupMode>("auto");
  const ok = validAssetCode(code);
  return (
    <>
      <InstitutionBar />
      <main className="mx-auto max-w-xl px-5 py-16">
        <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
          Create a space
          <Info text="Creating it generates every account's keys in the custody mock, funds Ops from friendbot, and has Ops create the Issuer, Treasury, Compliance and both clients' accounts in one transaction." />
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-neutral-400">
          One institution&apos;s setup on testnet, kept in this browser.
        </p>
        <div className="mt-6 flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-xs text-neutral-500">
            Asset code
            <input
              value={code}
              onChange={(e) => setCode(e.target.value.trim())}
              maxLength={12}
              className="w-40 rounded border border-neutral-800 bg-neutral-950 px-2.5 py-1.5 font-mono text-sm text-neutral-100 focus:border-neutral-600 focus:outline-none"
            />
          </label>
          <div className="flex flex-col gap-1 text-xs text-neutral-500">
            Setup
            <div role="radiogroup" aria-label="Setup" className="flex rounded border border-neutral-800 p-0.5">
              {MODES.map((m) => (
                <Tip key={m.mode} text={m.about(ok ? code : DEFAULT_ASSET_CODE)}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={mode === m.mode}
                    onClick={() => setMode(m.mode)}
                    className={`rounded px-2.5 py-1 text-sm transition-colors ${
                      mode === m.mode ? "bg-neutral-800 text-neutral-100" : "text-neutral-500 hover:text-neutral-300"
                    }`}
                  >
                    {m.label}
                  </button>
                </Tip>
              ))}
            </div>
          </div>
          <button type="button" className={BTN_PRIMARY} disabled={!ok} onClick={() => onCreate(code, mode)}>
            Create space
          </button>
        </div>
        {!ok && <p className="mt-2 text-xs text-red-300">1 to 12 letters or digits.</p>}
      </main>
    </>
  );
}

function SpaceScreen({
  space,
  setupError,
  onResume,
  onReset,
}: {
  space: Space;
  setupError: string | null;
  onResume: () => void;
  onReset: () => void;
}) {
  const view = useSpaceView(space);
  const custody = useCustodyView(space);
  const [role, setRoleState] = useState<AccountName>(() => {
    const saved = space.kv.getItem(`${space.prefix}role`);
    return (ACCOUNT_NAMES as readonly string[]).includes(saved ?? "") ? (saved as AccountName) : "ops";
  });
  const [drawer, setDrawer] = useState(false);

  const setRole = useCallback(
    (r: AccountName) => {
      setRoleState(r);
      space.kv.setItem(`${space.prefix}role`, r);
    },
    [space],
  );

  const token = view.record.contracts.token;
  const address = custody.accounts[role].address;
  // Recomputed when the role's keys appear or a token is deployed.
  const keys = useMemo(() => space.custody.keysFor(role, token), [space, role, address, token]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    void space.refresh().catch(() => {});
  }, [space]);

  const ctx: InstitutionCtx = useMemo(
    () => ({
      space,
      role,
      setRole,
      keys,
      openCustody: () => setDrawer(true),
      resetSpace: onReset,
    }),
    [space, role, setRole, keys, onReset],
  );

  return (
    <InstitutionProvider value={ctx}>
      <div className="sticky top-0 z-30">
        <Tracker />
      </div>
      {/* Bottom padding: the floating role and Custody buttons must not hide the last rows. */}
      <main className="mx-auto max-w-[96rem] space-y-5 px-5 pb-20 pt-6">
        {view.setupProgress && <AutoSetupBar p={view.setupProgress} />}
        {view.record.setup.mode !== "auto" && <ManualSetupHint />}
        {!view.setupComplete && !view.busy && (
          <div className="flex items-center gap-3 rounded border border-amber-700/50 bg-amber-950/30 px-3 py-2.5 text-sm text-amber-200">
            <span className="flex-1">
              Setup stopped before it finished{setupError ? `: ${setupError}` : "."}
            </span>
            <button type="button" className={BTN} onClick={onResume}>
              Resume setup
            </button>
          </div>
        )}
        {setupError && view.setupComplete && <ErrorBox size="sm">{setupError}</ErrorBox>}
        <Panels />
      </main>
      <RoleMenu />
      {/* Before the drawer, which covers it when open. */}
      <CustodyControls />
      <CustodyDrawer open={drawer} onClose={() => setDrawer(false)} />
    </InstitutionProvider>
  );
}
