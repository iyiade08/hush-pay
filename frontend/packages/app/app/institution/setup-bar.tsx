"use client";

/**
 * The setup's progression, above the panels.
 *
 * - Automatic: the stage running, of how many, while the setup runs.
 * - Manual: the same stages as a checklist read off the ledger, and a hint
 *   on the next one: who acts, and which button where. Gone once Treasury is
 *   registered, where the automatic setup stops too.
 */

import { flagsSet } from "@/lib/institution/classic";
import { ACCOUNTS, HOLDERS, type AccountName } from "@/lib/institution/custody";
import type { SpaceView } from "@/lib/institution/space";
import { useInstitution, useOperationsView, useSpaceView } from "./state";
import { LAYER, Named, SwitchTo, Tip } from "./ui";

/** The automatic setup's stages as a bar, with the one running. */
export function AutoSetupBar({ p }: { p: NonNullable<SpaceView["setupProgress"]> }) {
  return (
    <div className="rounded border border-neutral-800 bg-neutral-900/40 px-3 py-2.5 text-sm">
      <div className="flex items-center gap-3">
        <span className="text-neutral-200">Automatic setup</span>
        <span className="text-neutral-500">
          {p.done + 1} of {p.total} · {p.current}
        </span>
      </div>
      <div className="mt-2 h-1 overflow-hidden rounded bg-neutral-800">
        <div
          className="h-full rounded bg-indigo-500 transition-[width] duration-500"
          style={{ width: `${(p.done / p.total) * 100}%` }}
        />
      </div>
    </div>
  );
}

/** One setup stage: done (undefined while unread), who does it, and the button that does it. */
interface Stage {
  key: string;
  label: string;
  done: boolean | undefined;
  actor: AccountName;
  /** What happens, role names included. */
  text: string;
  /** Absent for the accounts, which run on their own. */
  press?: { button: string; place: string; layer: keyof typeof LAYER };
}

/** The automatic setup's stages (space.ts `#autoStages`, after the accounts), read off the view. */
function stages(view: SpaceView): Stage[] {
  const { record, asset, token } = view;
  const code = record.assetCode;
  const classic = (button: string, place: string) => ({ button, place, layer: "classic" as const });
  const confidential = (button: string, place: string) => ({ button, place, layer: "confidential" as const });
  const holder = (n: (typeof HOLDERS)[number]) => token.holders[n];
  return [
    { key: "accounts", label: "Accounts", done: view.setupComplete, actor: "ops", text: "Ops creates the accounts" },
    {
      key: "flags",
      label: `${code} flags`,
      done: asset.flags ? flagsSet(asset.flags) : undefined,
      actor: "issuer",
      text: `Issuer sets ${code}'s flags`,
      press: classic("Set flags", "at the top of the classic panel"),
    },
    // Onboarded = has a trustline: a frozen one was onboarded, and has no Onboard button.
    ...HOLDERS.map((n): Stage => {
      const tl = asset.trustlines[n];
      const label = ACCOUNTS[n].label;
      return {
        key: `onboard-${n}`,
        label: `Onboard ${label}`,
        done: tl === undefined ? undefined : tl !== null,
        actor: "issuer",
        text: `Issuer onboards ${label}`,
        press: classic("Onboard", `on ${label}'s row in the classic panel`),
      };
    }),
    {
      key: "sac",
      label: `${code} SAC`,
      done: !!record.contracts.sac,
      actor: "issuer",
      text: `Issuer deploys ${code}'s SAC`,
      press: classic("Deploy the SAC", "at the top of the classic panel"),
    },
    {
      key: "token",
      label: "Confidential token",
      done: !!token.contracts,
      actor: "issuer",
      text: "Issuer deploys the confidential token",
      press: confidential(token.deploying?.token ? "Resume the deploy" : "Deploy the token", "in the confidential panel"),
    },
    ...HOLDERS.map((n): Stage => {
      const label = ACCOUNTS[n].label;
      return {
        key: `allow-${n}`,
        label: `Allow ${label} in the token`,
        done: holder(n)?.allowed,
        actor: "issuer",
        text: `Issuer allows ${label} in the token`,
        press: confidential("Allow", `on ${label}'s row in the confidential panel`),
      };
    }),
    {
      key: "register",
      label: "Register Treasury in the token",
      done: holder("treasury")?.registered,
      actor: "issuer",
      text: "Issuer registers Treasury in the token",
      press: confidential("Register", "on Treasury's row in the confidential panel"),
    },
  ];
}

/**
 * A manual setup's progression: the stages done, and the next one as a hint.
 * Hidden until the next stage is read, so a finished space doesn't flash it
 * on load.
 */
export function ManualSetupHint() {
  const { space, role } = useInstitution();
  const view = useSpaceView(space);
  const { current } = useOperationsView(space);
  const all = stages(view);
  const next = all.find((s) => s.done !== true);
  if (!next || next.done === undefined) return null;
  // Stopped before the accounts: the page's "Resume setup" banner says so.
  if (!view.setupComplete && !view.busy) return null;
  const done = all.filter((s) => s.done).length;
  const waiting = !!current?.steps.some((s) => s.status === "waiting");

  return (
    <div className="rounded border border-neutral-800 bg-neutral-900/40 px-3 py-2.5 text-sm">
      <div className="flex items-center gap-3">
        <span className="text-neutral-200">Manual setup</span>
        <span className="text-neutral-500">
          {done} of {all.length}
        </span>
      </div>
      {/* Each segment's hover target is taller than the bar it draws. */}
      <div className="mt-1 flex gap-1" role="list" aria-label="Setup stages">
        {all.map((s) => (
          <Tip key={s.key} text={`${s.label}${s.done ? " · done" : s === next ? " · next" : ""}`} className="flex-1 py-1">
            <span
              role="listitem"
              aria-label={s.label}
              className={`h-1 w-full rounded ${
                s.done ? "bg-indigo-500" : s === next ? "animate-pulse bg-amber-400" : "bg-neutral-800"
              }`}
            />
          </Tip>
        ))}
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs">
        <span className="text-[10px] font-medium uppercase tracking-wide text-amber-300">Next</span>
        <span className="text-neutral-200">
          <Named text={next.text} />
        </span>
        <span className="text-neutral-600">·</span>
        {view.busy ? (
          waiting ? (
            <span className="text-amber-300/90">waiting for approval: Approve or Reject it in the tracker above</span>
          ) : (
            <span className="text-neutral-400">
              running: <Named text={view.busy.label} />
            </span>
          )
        ) : next.press ? (
          <>
            {role !== next.actor && (
              <>
                <SwitchTo to={next.actor} />
                <span className="text-neutral-500">then</span>
              </>
            )}
            <span className="text-neutral-400">
              {role === next.actor ? "Press" : "press"}{" "}
              <span className="rounded border border-neutral-700 px-1.5 py-0.5 font-medium text-neutral-200">
                {next.press.button}
              </span>{" "}
              <span className={LAYER[next.press.layer].text}>{next.press.place}</span>
            </span>
          </>
        ) : null}
      </div>
    </div>
  );
}
