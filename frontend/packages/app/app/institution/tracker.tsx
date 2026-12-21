"use client";

/**
 * The visual aid: a sticky header drawing one operation as numbered steps
 * (lib/institution/operations.ts).
 *
 * - Folded: the bar and a horizontal progression of numbered step labels.
 * - Unfolded: swimlanes, one column per lane (the participant that asked,
 *   Custody, Compliance, Stellar) and one row per step, in at most half the
 *   viewport, scrolling to follow the active step.
 *
 * Classic is teal and confidential violet, on the bar's left edge and each
 * step's marker; a deposit or withdrawal shows both, step by step. Role names,
 * the initiator's dot and the initiator and Compliance lanes carry the roles'
 * colors. A step waiting for approval carries Approve and Reject, in both
 * forms, and they work whatever role is selected. The bar holds the fold
 * toggle. The unfolded drawer's lane titles carry a menu of
 * earlier operations with their times (by default the tracker follows the
 * latest). No other place in the space shows a time.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { ACCOUNTS } from "@/lib/institution/custody";
import {
  LANES,
  OUTCOME_LABEL,
  signaturesText,
  type Lane,
  type Layer,
  type Operation,
  type OperationStatus,
  type Step,
  type StepStatus,
} from "@/lib/institution/operations";
import { SAMPLES, runSample, type SampleName } from "@/lib/institution/samples";
import { Dropdown, itemCls } from "../nav";
import { TxLink } from "../tx-link";
import { useInstitution, useOperationsView } from "./state";
import { BTN, BTN_APPROVE, BTN_REJECT, Named, ROLE, RoleDot, Tip, fmtTime } from "./ui";

const SHOW_SAMPLES = process.env.NODE_ENV === "development";

const LANE_INFO: Record<Exclude<Lane, "initiator">, { name: string; holds: string }> = {
  custody: { name: "Custody (mock)", holds: "Holds every account key and signs on request" },
  compliance: { name: "Compliance", holds: "Holds the audit key; approves deposits and transfers" },
  stellar: { name: "Stellar", holds: "Testnet" },
};

const ACCENT: Record<Layer, { dot: string; edge: string }> = {
  classic: { dot: "bg-teal-400", edge: "border-l-teal-500/70" },
  confidential: { dot: "bg-violet-400", edge: "border-l-violet-500/70" },
};

const OP_STATUS: Record<OperationStatus, { label: string; cls: string }> = {
  running: { label: "running", cls: "border-indigo-500/40 text-indigo-300" },
  waiting: { label: "awaiting approval", cls: "border-amber-500/50 bg-amber-500/10 text-amber-300" },
  done: { label: "done", cls: "border-emerald-500/40 text-emerald-300" },
  failed: { label: "failed", cls: "border-red-700 text-red-300" },
  rejected: { label: "rejected", cls: "border-red-700 text-red-300" },
  interrupted: { label: "interrupted", cls: "border-neutral-700 text-neutral-500" },
};

const isOpen = (s: StepStatus) => s === "active" || s === "waiting";
const reached = (s: StepStatus) => s !== "pending" && s !== "skipped";

function laneName(op: Operation, lane: Lane): string {
  return lane === "initiator" ? ACCOUNTS[op.initiator].label : LANE_INFO[lane].name;
}

export function Tracker() {
  const { space } = useInstitution();
  const { log, current } = useOperationsView(space);
  const foldKey = `${space.prefix}tracker`;
  const [folded, setFoldedState] = useState(() => space.kv.getItem(foldKey) !== "unfolded");
  // Set by the fold toggle only, so a page that loads unfolded doesn't slide.
  // While set, the one line and the swimlanes are both mounted, one sliding
  // open as the other slides shut, so the bar's height moves in one go.
  const [slide, setSlide] = useState<"down" | "up" | null>(null);
  // An earlier operation picked from the menu; null follows the latest.
  const [pinned, setPinned] = useState<string | null>(null);

  // A new operation takes the tracker back to following.
  useEffect(() => {
    if (current) setPinned(null);
  }, [current?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const setFolded = (f: boolean) => {
    setFoldedState(f);
    // No animation, so no animationend to finish a fold on: skip the slide.
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    setSlide(still ? null : f ? "up" : "down");
    space.kv.setItem(foldKey, f ? "folded" : "unfolded");
  };

  const op = (pinned ? log.find((o) => o.id === pinned) : null) ?? log[0] ?? null;
  const live = !!op && op.id === current?.id;

  return (
    <div
      className={`border-b border-l-2 border-b-neutral-800 bg-neutral-950 ${
        op ? ACCENT[op.layer].edge : "border-l-transparent"
      }`}
    >
      <div className="mx-auto max-w-[96rem] px-5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2">
          {op ? (
            <>
              <Tip text={`Asked by ${ACCOUNTS[op.initiator].label}`}>
                <RoleDot name={op.initiator} className="h-2.5 w-2.5" />
              </Tip>
              <span className="min-w-0 truncate text-sm font-medium text-neutral-100">
                <Named text={op.title} />
              </span>
              {op.simulated && (
                <Tip text="A scripted walk: nothing is signed or sent">
                  <span className="rounded border border-dashed border-neutral-600 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-neutral-400">
                    simulated
                  </span>
                </Tip>
              )}
            </>
          ) : (
            <span className="text-xs text-neutral-600">No operation yet.</span>
          )}
          <span className="flex-1" />
          {op && (
            <button
              type="button"
              // Fixed width: the two labels don't shift the bar when toggled.
              className={`${BTN} w-28`}
              onClick={() => setFolded(!folded)}
              aria-expanded={!folded}
              title={folded ? "Show the swimlanes" : "Back to one line"}
            >
              {folded ? "Show details ▾" : "Hide details ▴"}
            </button>
          )}
        </div>
        {op && (folded || slide === "down") && (
          <Slide dir={slide && (slide === "up" ? "open" : "shut")} onEnd={() => setSlide(null)}>
            <Folded op={op} live={live} />
          </Slide>
        )}
        {op && (!folded || slide === "up") && (
          <Slide dir={slide && (slide === "down" ? "open" : "shut")} onEnd={() => setSlide(null)}>
            <Swimlanes
              op={op}
              live={live}
              menu={
                <OperationsMenu
                  log={log}
                  selected={op.id}
                  following={pinned === null}
                  onPick={setPinned}
                  busy={!!current}
                />
              }
            />
          </Slide>
        )}
      </div>
    </div>
  );
}

/** A grid row grown from nothing to its content's height, or shrunk back. */
function Slide({ dir, onEnd, children }: { dir: "open" | "shut" | null; onEnd: () => void; children: React.ReactNode }) {
  return (
    <div
      className={`grid ${dir === "open" ? "animate-unfold" : dir === "shut" ? "animate-fold" : ""}`}
      onAnimationEnd={(e) => e.target === e.currentTarget && onEnd()}
    >
      {/* Clipped only while sliding, so the History menu can open past the drawer. */}
      <div className={`min-h-0 ${dir ? "overflow-hidden" : ""}`}>{children}</div>
    </div>
  );
}

function OperationsMenu({
  log,
  selected,
  following,
  onPick,
  busy,
}: {
  log: Operation[];
  selected: string | null;
  following: boolean;
  onPick: (id: string | null) => void;
  busy: boolean;
}) {
  const { space } = useInstitution();
  const play = (name: SampleName) => void runSample(space.operations, name).catch(() => {});
  return (
    <Dropdown
      label=""
      triggerText={log.length ? `History · ${log.length}` : "History"}
      triggerCls="!py-0.5 text-neutral-300"
    >
      <div className="max-h-[60vh] w-96 overflow-y-auto">
        <button type="button" role="menuitem" onClick={() => onPick(null)} className={itemCls(following)}>
          Follow the latest
        </button>
        {log.map((o) => (
          <button
            key={o.id}
            type="button"
            role="menuitem"
            onClick={() => onPick(o.id)}
            className={itemCls(!following && o.id === selected)}
          >
            <span className="flex items-center gap-2">
              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${ACCENT[o.layer].dot}`} aria-hidden />
              <span className="shrink-0 text-[11px] text-neutral-600">{fmtTime(o.createdAt)}</span>
              <span className="min-w-0 flex-1 truncate">
                <Named text={o.title} />
              </span>
              <span className={`shrink-0 text-[10px] ${OP_STATUS[o.status].cls.split(" ").filter((c) => c.startsWith("text-")).join(" ")}`}>
                {OP_STATUS[o.status].label}
              </span>
            </span>
          </button>
        ))}
        {SHOW_SAMPLES && (
          <>
            <div className="my-1 border-t border-neutral-800" />
            <p className="px-3 py-1 text-[10px] uppercase tracking-wide text-neutral-600">Samples · sign and send nothing</p>
            {(Object.keys(SAMPLES) as SampleName[]).map((n) => (
              <button
                key={n}
                type="button"
                role="menuitem"
                disabled={busy}
                onClick={() => play(n)}
                className={`${itemCls(false)} disabled:opacity-40`}
              >
                Play: {SAMPLES[n]}
              </button>
            ))}
          </>
        )}
      </div>
    </Dropdown>
  );
}

// ---------------------------------------------------------------------------
// Folded: one row of numbered labels
// ---------------------------------------------------------------------------

/** The operation's error when no step carries it (it stopped between steps). */
function looseError(op: Operation): string | null {
  return op.error && !op.steps.some((s) => s.error) ? op.error : null;
}

function Folded({ op, live }: { op: Operation; live: boolean }) {
  const error = op.steps.find((s) => s.status === "failed")?.error ?? looseError(op);
  return (
    // The sideways scroll clips every edge, and a pulsing number's ping reaches
    // 10px past its dot: pad 10px all round, pulled back by the margins.
    <div className="-mx-2.5 -mt-2 flex items-center gap-1.5 overflow-x-auto p-2.5 text-xs">
      {op.steps.map((s, i) => (
        <span key={s.key} className="flex shrink-0 items-center gap-1.5">
          {i > 0 && <span className={`h-px w-4 ${reached(s.status) ? "bg-neutral-500" : "bg-neutral-800"}`} aria-hidden />}
          <Num step={s} op={op} />
          <span className={`whitespace-nowrap ${labelCls(s.status)}`} title={s.error ?? s.title ?? s.label}>
            {s.label}
          </span>
          {s.status === "waiting" && live && <Decide op={op} step={s} compact />}
        </span>
      ))}
      {error && (
        <span
          className="ml-2 min-w-0 truncate rounded border border-red-800/70 bg-red-950/60 px-2 py-px font-medium text-red-200"
          title={error}
        >
          {error}
        </span>
      )}
    </div>
  );
}

function Num({ step, op }: { step: Step; op: Operation }) {
  const fill = ACCENT[step.layer ?? op.layer].dot;
  const base = "relative flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold tabular-nums";
  switch (step.status) {
    case "done":
      return <span className={`${base} ${fill} text-neutral-950`}>{step.n}</span>;
    case "active":
    case "waiting":
      return (
        <span className={`${base} bg-amber-400 text-neutral-950`}>
          <span className="absolute inset-0 animate-ping rounded-full bg-amber-400 opacity-50" aria-hidden />
          <span className="relative">{step.n}</span>
        </span>
      );
    case "failed":
      return <span className={`${base} bg-red-500 text-neutral-950`}>{step.n}</span>;
    case "skipped":
      return <span className={`${base} border border-dashed border-neutral-700 text-neutral-600`}>{step.n}</span>;
    default:
      return <span className={`${base} border border-neutral-700 text-neutral-500`}>{step.n}</span>;
  }
}

function labelCls(s: StepStatus): string {
  switch (s) {
    case "done":
      return "text-neutral-200";
    case "active":
    case "waiting":
      return "font-medium text-amber-300";
    case "failed":
      return "text-red-300";
    case "skipped":
      return "text-neutral-600 line-through decoration-neutral-700";
    default:
      return "text-neutral-500";
  }
}

/** Approve and Reject for a waiting step; also used by Compliance's panel. */
export function Decide({ op, step, compact = false }: { op: Operation; step: Step; compact?: boolean }) {
  const { space } = useInstitution();
  const pad = compact ? "!px-2 !py-0.5" : "";
  return (
    <span className="flex gap-1.5">
      <button type="button" className={`${BTN_APPROVE} ${pad}`} onClick={() => space.operations.approve(op.id, step.key)}>
        {step.approveLabel ?? "Approve"}
      </button>
      <button type="button" className={`${BTN_REJECT} ${pad}`} onClick={() => space.operations.reject(op.id, step.key)}>
        Reject
      </button>
    </span>
  );
}

// ---------------------------------------------------------------------------
// Unfolded: swimlanes
// ---------------------------------------------------------------------------

/** Left edge of lane `i`'s marker, in a row whose first column is the step number. */
const NUM_COL = "2.5rem";
const laneX = (i: number) => `calc(${NUM_COL} + (100% - ${NUM_COL}) * ${i} / ${LANES.length} + 22px)`;
const GRID = { gridTemplateColumns: `${NUM_COL} repeat(${LANES.length}, minmax(0, 1fr))` };

/** `menu` sits at the right end of the lane titles: the History menu. */
function Swimlanes({ op, live, menu }: { op: Operation; live: boolean; menu: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const focus = useMemo(
    () => op.steps.find((s) => isOpen(s.status)) ?? op.steps.find((s) => s.status === "failed") ?? null,
    [op],
  );

  // Keep the active step in view inside the tracker's own scroll.
  useEffect(() => {
    const el = box.current;
    if (!el || !focus) return;
    const row = el.querySelector<HTMLElement>(`[data-step="${focus.key}"]`);
    if (!row) return;
    const top = row.offsetTop - el.clientHeight / 3;
    el.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  }, [focus?.key, op.id]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    // Not overflow-hidden: the History menu opens down past the box. The stripes
    // need no clipping, as neither corner column is striped.
    <div className="relative mb-2.5 rounded border border-neutral-800">
      <div className="pointer-events-none absolute inset-0 grid" style={GRID} aria-hidden>
        <div />
        {LANES.map((l, i) => (
          <div key={l} className={i % 2 === 0 ? "bg-neutral-900/50" : ""} />
        ))}
      </div>
      <div className="relative grid border-b border-neutral-800" style={GRID}>
        <div className="px-2 py-2 text-[10px] uppercase tracking-wide text-neutral-600">#</div>
        {LANES.map((l, i) => {
          const who = l === "initiator" ? op.initiator : l === "compliance" ? "compliance" : null;
          return (
            <div key={l} className="flex min-w-0 items-center gap-2 px-3 py-2">
              <Tip text={l === "initiator" ? "Asks for the operation" : LANE_INFO[l].holds} className="min-w-0 max-w-full">
                <span
                  className={`flex min-w-0 items-center gap-1.5 truncate text-xs font-semibold uppercase tracking-wide ${
                    who ? ROLE[who].text : "text-neutral-300"
                  }`}
                >
                  {who && <RoleDot name={who} />}
                  {laneName(op, l)}
                </span>
              </Tip>
              {/* Negative margin: the menu's trigger doesn't make the title row taller. */}
              {i === LANES.length - 1 && <div className="-my-1 ml-auto shrink-0">{menu}</div>}
            </div>
          );
        })}
      </div>
      {/* With the bar and the lane titles, the tracker stays within half the viewport. */}
      <div ref={box} className="relative max-h-[max(9rem,calc(50vh-7.5rem))] overflow-y-auto py-1.5">
        {op.steps.map((s, i) => (
          <Row key={s.key} op={op} step={s} prev={op.steps[i - 1] ?? null} next={op.steps[i + 1] ?? null} live={live} />
        ))}
        {looseError(op) && <p className="px-3 pb-1 pt-2 text-[11px] text-red-300">{looseError(op)}</p>}
      </div>
    </div>
  );
}

function Row({
  op,
  step,
  prev,
  next,
  live,
}: {
  op: Operation;
  step: Step;
  prev: Step | null;
  next: Step | null;
  live: boolean;
}) {
  const li = LANES.indexOf(step.lane);
  const pi = prev ? LANES.indexOf(prev.lane) : li;
  const line = (lit: boolean) => (lit ? "bg-neutral-500" : "bg-neutral-800");
  const outcome = step.approval?.outcome;
  const sigs = step.signatures?.length ? signaturesText(step.signatures) : null;
  const sub = [step.status === "waiting" ? "waiting for approval" : outcome && OUTCOME_LABEL[outcome], sigs, step.detail]
    .filter(Boolean)
    .join(" · ");

  // Elbow connectors: down from the previous marker to the row's top edge,
  // along it to this lane, down to this marker. Running along the edge keeps
  // the lines out of the step text.
  return (
    <div data-step={step.key} className="relative grid" style={{ ...GRID, minHeight: 52 }}>
      {prev && pi !== li && (
        <div
          className={`absolute top-0 h-px ${line(reached(step.status))}`}
          style={{
            left: laneX(Math.min(pi, li)),
            width: `calc((100% - ${NUM_COL}) * ${Math.abs(li - pi)} / ${LANES.length})`,
          }}
        />
      )}
      {prev && <div className={`absolute top-0 h-1/2 w-px ${line(reached(step.status))}`} style={{ left: laneX(li) }} />}
      {next && <div className={`absolute top-1/2 h-1/2 w-px ${line(reached(next.status))}`} style={{ left: laneX(li) }} />}

      <div className="flex items-center justify-end px-2 font-mono text-[11px] tabular-nums text-neutral-600">{step.n}</div>
      <div className="relative z-10 flex items-center py-1.5 pl-3 pr-3" style={{ gridColumn: `${li + 2} / span ${LANES.length - li}` }}>
        <Num step={step} op={op} />
        <div className="ml-2.5 min-w-0 max-w-[36rem]">
          <div className="flex items-baseline gap-2">
            <span className={`text-sm leading-snug ${labelCls(step.status)}`}>
              {step.status === "pending" || step.status === "skipped" ? (
                (step.title ?? step.label)
              ) : (
                <Named text={step.title ?? step.label} />
              )}
            </span>
          </div>
          {sub && (
            <div
              className={`mt-0.5 break-words text-[11px] leading-snug ${
                step.status === "waiting" ? "text-amber-300/80" : "text-neutral-400"
              }`}
            >
              {sub}
            </div>
          )}
          {step.tx && (
            <div className="mt-0.5 text-[11px]">
              <TxLink hash={step.tx.hash} variant="button" />
            </div>
          )}
          {step.error && <div className="mt-0.5 break-words text-[11px] text-red-300">{step.error}</div>}
          {step.status === "waiting" && live && (
            <div className="mt-1.5">
              <Decide op={op} step={step} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
