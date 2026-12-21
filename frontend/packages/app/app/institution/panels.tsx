"use client";

/**
 * The body: the active role's view of the asset in each layer, classic on the
 * left (teal), confidential on the right (violet), each on its own tinted
 * background; side by side on a wide screen, stacked on a narrow one. The
 * active role is on the floating button at the bottom left, in its color.
 */

import type { AccountName } from "@/lib/institution/custody";
import { ComplianceClassic } from "./classic/compliance";
import { HolderClassic } from "./classic/holder";
import { IssuerClassic } from "./classic/issuer";
import { OpsClassic } from "./classic/ops";
import { ComplianceConfidential } from "./confidential/compliance";
import { HolderConfidential } from "./confidential/holder";
import { IssuerConfidential } from "./confidential/issuer";
import { useInstitution, useSpaceView } from "./state";
import { EyeIcon, Info, LAYER, LockIcon } from "./ui";

type Layer = keyof typeof LAYER;

function ConfidentialView({ role }: { role: AccountName }) {
  switch (role) {
    case "ops":
      return <p className="text-sm text-neutral-600">Ops has no part in the confidential token.</p>;
    case "issuer":
      return <IssuerConfidential />;
    case "compliance":
      return <ComplianceConfidential />;
    default:
      return <HolderConfidential name={role} />;
  }
}

function ClassicView({ role }: { role: AccountName }) {
  switch (role) {
    case "ops":
      return <OpsClassic />;
    case "issuer":
      return <IssuerClassic />;
    case "compliance":
      return <ComplianceClassic />;
    default:
      return <HolderClassic name={role} />;
  }
}

export function Panels() {
  const { space, role } = useInstitution();
  const asset = useSpaceView(space).record.assetCode;

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Panel layer="classic" title={`${asset} on the ledger`}>
        {/* Keyed: a role's form state (recipient, amounts) must not carry over to the next. */}
        <ClassicView key={role} role={role} />
      </Panel>
      <Panel layer="confidential" title={`${asset} in the token`}>
        <ConfidentialView key={role} role={role} />
      </Panel>
    </div>
  );
}

function Panel({ layer, title, children }: { layer: Layer; title: string; children: React.ReactNode }) {
  const l = LAYER[layer];
  return (
    <section className={`rounded-lg border ${l.border} ${l.panel}`}>
      <header className={`flex items-center gap-2 rounded-t-lg border-b ${l.border} ${l.head} px-4 py-2.5`}>
        <span className={l.text}>{layer === "classic" ? <EyeIcon className="h-4 w-4" /> : <LockIcon className="h-4 w-4" />}</span>
        <span className={`text-xs font-semibold uppercase tracking-wider ${l.text}`}>{l.label}</span>
        <span className="text-xs text-neutral-400">· {title}</span>
        <Info text={l.about} />
      </header>
      <div className="p-4">{children}</div>
    </section>
  );
}
