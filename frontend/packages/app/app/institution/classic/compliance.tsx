"use client";

/**
 * Compliance in the classic panel: each holder's trustline against its cap,
 * and the feed of the asset's events (the SAC's, which carry every classic
 * operation: mints, payments, clawbacks, authorization changes, and the
 * crossings into and out of the token). The cap counts the holder's balance
 * in the token too, as Compliance decrypts it. Classic payments are not
 * gated: Compliance flags a holder over its cap and leaves the remedy to the
 * Issuer.
 */

import { useState } from "react";
import { capOf } from "@/lib/institution/asset";
import { capStanding } from "@/lib/institution/compliance";
import { HOLDERS } from "@/lib/institution/custody";
import { errMsg } from "@/lib/err";
import { Addr } from "../../addr";
import { ErrorBox } from "../../error-box";
import { useCustodyView, useInstitution, useSpaceView } from "../state";
import { BTN, RoleName, SectionTitle, Tip, TrustlineBadge, fmtAmount } from "../ui";
import { FeedList } from "./feed";

const PAGE = 50;

export function ComplianceClassic() {
  const { space } = useInstitution();
  const view = useSpaceView(space);
  const custody = useCustodyView(space);
  const [shown, setShown] = useState(PAGE);
  const [error, setError] = useState<string | null>(null);

  const { record, asset: st } = view;
  const code = record.assetCode;
  const feed = st.feed;

  const refresh = async () => {
    setError(null);
    try {
      await space.refresh();
    } catch (e) {
      setError(errMsg(e));
    }
  };

  return (
    <div className="space-y-6">
      <section>
        <SectionTitle info="Classic payments are not gated. Compliance flags a holder whose total, here and in the token, is over its cap and leaves the remedy to the Issuer. The breakdown is in the confidential panel.">
          Holders
        </SectionTitle>
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-[11px] uppercase tracking-wide text-neutral-600">
              <th className="pb-1.5 font-medium">Holder</th>
              <th className="pb-1.5 font-medium">Trustline</th>
              <th className="pb-1.5 text-right font-medium">{code}</th>
              <th className="pb-1.5 pl-4 text-right font-medium">Cap</th>
              <th className="pb-1.5" />
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-900">
            {HOLDERS.map((n) => {
              const address = custody.accounts[n].address;
              const tl = address ? st.trustlines[n] : null;
              const cap = capOf(record, n);
              const audited = view.token.compliance.audited[n];
              const s = capStanding(tl?.balance ?? 0n, audited ?? undefined, cap);
              const over = !!tl && s.over;
              const why =
                s.confidential === null
                  ? `${fmtAmount(s.classic)} on the trustline alone is over ${fmtAmount(cap ?? 0n)}`
                  : `${fmtAmount(s.classic)} on the trustline + ${fmtAmount(s.confidential)} in the token = ${fmtAmount(
                      s.total!,
                    )} > ${fmtAmount(cap ?? 0n)}`;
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
                    {address ? <TrustlineBadge tl={tl} /> : <span className="text-[11px] text-neutral-600">not onboarded</span>}
                  </td>
                  <td
                    className={`py-2 pr-3 text-right font-mono text-xs tabular-nums ${over ? "text-red-300" : "text-neutral-300"}`}
                  >
                    {tl ? fmtAmount(tl.balance) : ""}
                  </td>
                  <td className="py-2 pl-4 pr-3 text-right font-mono text-xs tabular-nums text-neutral-400">
                    {cap === null ? <span className="font-sans text-neutral-600">no cap</span> : fmtAmount(cap)}
                  </td>
                  <td className="py-2 text-right">
                    {over && (
                      <Tip text={`${why}: classic payments are not gated, so the Issuer decides (freeze, claw back)`}>
                        <span className="rounded border border-red-700/60 bg-red-950/40 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-red-300">
                          over cap
                        </span>
                      </Tip>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <section>
        <SectionTitle
          info={`The asset contract's events, which carry every classic operation on ${code}: anyone can read them, amounts included.`}
          right={
            <>
              {feed.scannedTo && (
                <span className="text-[11px] text-neutral-600">
                  ledgers {feed.from}–{feed.scannedTo}
                </span>
              )}
              <button type="button" className={BTN} onClick={refresh} disabled={feed.syncing}>
                {feed.syncing ? "Reading…" : "Refresh"}
              </button>
            </>
          }
        >
          Feed · {code} on the ledger
        </SectionTitle>
        {!record.assetSince ? (
          <p className="text-xs text-neutral-600">The asset&apos;s history starts when the Issuer sets its flags.</p>
        ) : (
          <>
            {feed.gap && (
              <p className="mb-2 rounded border border-amber-700/50 bg-amber-950/30 px-2.5 py-1.5 text-[11px] text-amber-200">
                Ledgers {feed.gap.from}–{feed.gap.to} left the RPC&apos;s retention (about seven days) before this browser
                read them; their events are missing here.
              </p>
            )}
            <FeedList events={feed.events.slice(-shown)} empty="No events yet." />
            {feed.events.length > shown && (
              <button
                type="button"
                className="mt-2 text-[11px] text-neutral-500 underline decoration-dotted underline-offset-2 hover:text-neutral-200"
                onClick={() => setShown(shown + PAGE)}
              >
                Show {Math.min(PAGE, feed.events.length - shown)} older
              </button>
            )}
          </>
        )}
        {(error ?? feed.error) && (
          <ErrorBox size="sm" className="mt-2">
            {error ?? feed.error}
          </ErrorBox>
        )}
      </section>
    </div>
  );
}
