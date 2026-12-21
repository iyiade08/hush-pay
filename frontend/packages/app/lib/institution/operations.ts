/**
 * Operations: what the space does, one at a time, each drawn by the tracker
 * as a numbered list of steps across four lanes: the participant that asked
 * for it, Custody, Compliance and Stellar.
 *
 * An operation declares its steps up front, so the tracker shows what is
 * still to come, and its body moves through them:
 *
 *   - `at(key)` makes a step the active one. Earlier steps still active are
 *     done; earlier steps never reached are skipped.
 *   - `signFor(account, …)` hands out custody for `account` with its request
 *     mapped onto two steps: the approval step goes active when the request
 *     is logged, waits (with Approve and Reject) while custody holds it, and
 *     is done once custody lets it sign; every signature made in it is listed
 *     on the "signed" step.
 *   - `decision(key)` waits for Approve or Reject on a step that is not a
 *     custody signature, such as Compliance agreeing to build a clawback
 *     proof.
 *   - `confirmed(key, sent)` closes a step with its transaction.
 *
 * When the body returns, steps still active are done and steps never reached
 * are skipped. When it throws, the active step fails with the error, and the
 * operation counts as rejected if someone pressed Reject or Compliance
 * refused.
 *
 * Auto-approve is custody's flag: it lets custody requests through and also
 * passes every `decision`. A rule that fails is a rejection either way.
 *
 * The log persists (the last {@link MAX_LOG} operations). An operation open
 * when the page went away loads as interrupted.
 */

import {
  ACCOUNTS,
  RequestRejectedError,
  type AccountName,
  type ApprovalMode,
  type Custody,
  type SignFor,
  type SigningSession,
} from "./custody";
import { errMsg } from "../err";
import { readJson, writeJson, type KV } from "./storage";

// ---------------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------------

export type Lane = "initiator" | "custody" | "compliance" | "stellar";
export const LANES: readonly Lane[] = ["initiator", "custody", "compliance", "stellar"];

export type Layer = "classic" | "confidential";

/**
 * - `waiting`: active, and held for Approve or Reject.
 * - `skipped`: the operation finished, or moved past it, without it.
 */
export type StepStatus = "pending" | "active" | "waiting" | "done" | "failed" | "skipped";

export type OperationStatus = "running" | "waiting" | "done" | "failed" | "rejected" | "interrupted";

/** How an approval step ended. `by-rule`: passed by a rule, with no button (a self-deposit). */
export type ApprovalOutcome = ApprovalMode | "rejected";

export interface StepSpec {
  key: string;
  lane: Lane;
  /** Short, for the folded tracker: "Ops · Custody approval". */
  label: string;
  /** For the unfolded tracker: "Signature request · Ops". Defaults to `label`. */
  title?: string;
  detail?: string;
  /** Accent, when it differs from the operation's (a deposit's last step). */
  layer?: Layer;
  /** The Approve button's text while the step waits: "Approve and build proof". */
  approveLabel?: string;
}

export interface StepSignature {
  account: AccountName;
  kind: "transaction" | "authorization";
}

export interface Step extends StepSpec {
  /** 1-based, in declaration order. */
  n: number;
  status: StepStatus;
  startedAt?: string;
  endedAt?: string;
  /** Set on a step that waits, or waited, for Approve. */
  approval?: {
    /** The custody request behind it; none for a {@link Op.decision}. */
    requestId?: string;
    outcome?: ApprovalOutcome;
  };
  /** Signatures custody made during the step. */
  signatures?: StepSignature[];
  /** The transaction that closed it. */
  tx?: { hash: string; ledger?: number };
  error?: string;
}

export interface OperationSpec {
  title: string;
  layer: Layer;
  /** Set on a deposit (`in`: classic → confidential) and a withdrawal (`out`). */
  crossing?: "in" | "out";
  initiator: AccountName;
  /** A scripted walk that signs and sends nothing. */
  simulated?: boolean;
  /**
   * Pass every approval of this operation, custody's and the tracker's, as
   * auto-approve does, without changing that setting: the automatic setup.
   */
  autoApprove?: boolean;
  steps: StepSpec[];
}

export interface Operation extends Omit<OperationSpec, "steps"> {
  id: string;
  status: OperationStatus;
  steps: Step[];
  createdAt: string;
  endedAt?: string;
  error?: string;
}

/** The steps {@link Op.signFor} maps one custody request onto. */
export interface SignSteps {
  /** Goes active when the request is logged, waits while custody holds it, done once it may sign. */
  approval: string;
  /** Lists every signature the request makes. */
  signed?: string;
  /** Goes active once a transaction is signed; the body closes it with {@link Op.confirmed}. */
  submitted?: string;
}

export interface OperationsView {
  /** Newest first. */
  log: Operation[];
  /** The one in flight. */
  current: Operation | null;
}

export class SpaceBusyError extends Error {
  constructor(running: string) {
    super(`"${running}" is still running; one operation at a time`);
    this.name = "SpaceBusyError";
  }
}

/** Reject pressed on a {@link Op.decision} step. */
export class DecisionRejectedError extends Error {
  constructor(
    readonly step: string,
    reason?: string,
  ) {
    super(`not approved: ${step}${reason ? ` (${reason})` : ""}`);
    this.name = "DecisionRejectedError";
  }
}

/** A refusal by a person or a rule, as opposed to a failure. */
export function isRejection(e: unknown): boolean {
  return (
    e instanceof RequestRejectedError ||
    e instanceof DecisionRejectedError ||
    (e instanceof Error && e.name === "ComplianceRefusedError")
  );
}

export const MAX_LOG = 50;

function now(): string {
  return new Date().toISOString();
}

function newId(): string {
  const b = new Uint8Array(6);
  globalThis.crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

/** A contract error in plain words (`errMsg`), anything else as thrown. */
function errText(e: unknown): string {
  return errMsg(e);
}

const OPEN_STEP: StepStatus[] = ["active", "waiting"];

// ---------------------------------------------------------------------------
// The runner
// ---------------------------------------------------------------------------

interface Stored {
  v: 1;
  log: Operation[];
}

export class Operations {
  readonly #kv: KV;
  readonly #key: string;
  readonly #custody: Custody;
  #log: Operation[];
  #current: Operation | null = null;
  #view: OperationsView;
  #closed = false;
  readonly #listeners = new Set<() => void>();
  /** Approve/Reject callbacks of {@link Op.decision} steps, by `opId:key`. */
  readonly #decisions = new Map<string, (ok: boolean, reason?: string, auto?: boolean) => void>();

  constructor(kv: KV, key: string, custody: Custody) {
    this.#kv = kv;
    this.#key = key;
    this.#custody = custody;
    const loaded = readJson<Stored>(kv, key);
    this.#log = loaded?.v === 1 ? loaded.log : [];
    let changed = false;
    for (const op of this.#log) {
      if (op.status !== "running" && op.status !== "waiting") continue;
      op.status = "interrupted";
      op.endedAt ??= now();
      op.error ??= "the page went away before it finished";
      for (const s of op.steps) {
        if (OPEN_STEP.includes(s.status)) Object.assign(s, { status: "failed", endedAt: op.endedAt, error: op.error });
      }
      changed = true;
    }
    this.#view = this.#buildView();
    if (changed) this.#persist();
  }

  // -- observation -------------------------------------------------------------

  subscribe = (fn: () => void): (() => void) => {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  };

  view = (): OperationsView => this.#view;

  #buildView(): OperationsView {
    const log = structuredClone([...this.#log].reverse());
    return { log, current: this.#current ? (log.find((o) => o.id === this.#current!.id) ?? null) : null };
  }

  #persist(): void {
    if (this.#log.length > MAX_LOG) this.#log = this.#log.slice(-MAX_LOG);
    if (!this.#closed) writeJson(this.#kv, this.#key, { v: 1, log: this.#log } satisfies Stored);
    this.#view = this.#buildView();
    for (const fn of this.#listeners) fn();
  }

  // -- running -------------------------------------------------------------------

  /**
   * Run one operation. Its first step (the request) is active from the start.
   *
   * @throws {@link SpaceBusyError} while another operation runs.
   */
  async run<T>(spec: OperationSpec, fn: (op: Op) => Promise<T>): Promise<T> {
    if (this.#current) throw new SpaceBusyError(this.#current.title);
    const keys = new Set<string>();
    for (const s of spec.steps) {
      if (keys.has(s.key)) throw new Error(`operation "${spec.title}": step key "${s.key}" twice`);
      keys.add(s.key);
    }
    const { steps, ...rest } = spec;
    const op: Operation = {
      ...rest,
      id: newId(),
      status: "running",
      steps: steps.map((s, i) => ({ ...s, n: i + 1, status: "pending" })),
      createdAt: now(),
    };
    this.#log.push(op);
    this.#current = op;
    const handle = new Op(this, op, this.#custody);
    if (op.steps.length > 0) handle.at(op.steps[0].key);
    else this.#persist();

    try {
      const out = await fn(handle);
      const at = now();
      for (const s of op.steps) {
        if (OPEN_STEP.includes(s.status)) Object.assign(s, { status: "done", endedAt: at });
        else if (s.status === "pending") s.status = "skipped";
      }
      op.status = "done";
      op.endedAt = at;
      return out;
    } catch (e) {
      const at = now();
      const msg = errText(e);
      let marked = false;
      for (const s of op.steps) {
        if (OPEN_STEP.includes(s.status)) {
          Object.assign(s, { status: "failed", endedAt: at, error: s.error ?? msg });
          marked = true;
        } else if (s.status === "failed") {
          marked = true;
        }
      }
      // Failed between steps: pin it on the last step reached.
      if (!marked) {
        const last = [...op.steps].reverse().find((s) => s.status === "done");
        if (last) Object.assign(last, { status: "failed", error: msg });
      }
      op.status = isRejection(e) ? "rejected" : "failed";
      op.error = msg;
      op.endedAt = at;
      throw e;
    } finally {
      for (const k of [...this.#decisions.keys()]) if (k.startsWith(`${op.id}:`)) this.#decisions.delete(k);
      this.#current = null;
      this.#persist();
    }
  }

  /** Called by {@link Op} after it changed the operation in place. */
  _changed(op: Operation): void {
    const waiting = op.steps.some((s) => s.status === "waiting");
    if (op.status === "running" || op.status === "waiting") op.status = waiting ? "waiting" : "running";
    this.#persist();
  }

  _waitDecision(op: Operation, key: string): Promise<{ ok: boolean; reason?: string; auto: boolean }> {
    return new Promise((resolve) =>
      this.#decisions.set(`${op.id}:${key}`, (ok, reason, auto = false) => resolve({ ok, reason, auto })),
    );
  }

  // -- approvals -----------------------------------------------------------------

  /** Approve the waiting step `key` of operation `opId`, whatever role is active. */
  approve(opId: string, key: string): void {
    this.#decide(opId, key, true);
  }

  reject(opId: string, key: string, reason?: string): void {
    this.#decide(opId, key, false, reason);
  }

  #decide(opId: string, key: string, ok: boolean, reason?: string): void {
    const op = this.#current;
    if (!op || op.id !== opId) return;
    const step = op.steps.find((s) => s.key === key);
    if (!step || step.status !== "waiting") return;
    const requestId = step.approval?.requestId;
    if (requestId) {
      if (ok) this.#custody.approve(requestId);
      else this.#custody.reject(requestId, reason);
      return;
    }
    const cb = this.#decisions.get(`${opId}:${key}`);
    if (!cb) return;
    this.#decisions.delete(`${opId}:${key}`);
    cb(ok, reason);
  }

  get autoApprove(): boolean {
    return this.#custody.view().autoApprove;
  }

  /** Custody's auto-approve, which also passes {@link Op.decision}; turning it on releases what waits. */
  setAutoApprove(on: boolean): void {
    this.#custody.setAutoApprove(on);
    if (!on) return;
    for (const [k, cb] of [...this.#decisions]) {
      this.#decisions.delete(k);
      cb(true, undefined, true);
    }
  }

  /** Stop persisting and refuse whatever waits, for a space being reset. */
  close(reason: string): void {
    this.#closed = true;
    for (const [k, cb] of [...this.#decisions]) {
      this.#decisions.delete(k);
      cb(false, reason);
    }
  }
}

// ---------------------------------------------------------------------------
// One operation's handle
// ---------------------------------------------------------------------------

export class Op {
  readonly #ops: Operations;
  readonly #op: Operation;
  readonly #custody: Custody;

  constructor(ops: Operations, op: Operation, custody: Custody) {
    this.#ops = ops;
    this.#op = op;
    this.#custody = custody;
  }

  get id(): string {
    return this.#op.id;
  }

  #step(key: string): Step {
    const s = this.#op.steps.find((x) => x.key === key);
    if (!s) throw new Error(`operation "${this.#op.title}" has no step "${key}"`);
    return s;
  }

  #apply(s: Step, patch: Partial<Step> | undefined): void {
    if (patch) Object.assign(s, patch);
  }

  /**
   * Make `key` the active step. Earlier steps still active become done;
   * earlier steps never reached are skipped.
   */
  at(key: string, patch?: Partial<StepSpec>): void {
    const target = this.#step(key);
    const t = now();
    for (const s of this.#op.steps) {
      if (s.n >= target.n) break;
      if (OPEN_STEP.includes(s.status)) Object.assign(s, { status: "done", endedAt: s.endedAt ?? t });
      else if (s.status === "pending") s.status = "skipped";
    }
    if (target.status === "pending" || target.status === "skipped") {
      target.status = "active";
      target.startedAt = t;
    }
    this.#apply(target, patch);
    this.#ops._changed(this.#op);
  }

  /** Mark `key` done, from whatever state it is in. */
  done(key: string, patch?: Partial<Step>): void {
    const s = this.#step(key);
    const t = now();
    if (s.status === "pending" || s.status === "skipped") s.startedAt = t;
    Object.assign(s, { status: "done", endedAt: t });
    this.#apply(s, patch);
    this.#ops._changed(this.#op);
  }

  /** Mark `key` skipped, with a reason in its detail. */
  skip(key: string, detail?: string): void {
    const s = this.#step(key);
    s.status = "skipped";
    if (detail !== undefined) s.detail = detail;
    this.#ops._changed(this.#op);
  }

  /** Change a step's text without moving it. */
  update(key: string, patch: Partial<StepSpec>): void {
    this.#apply(this.#step(key), patch);
    this.#ops._changed(this.#op);
  }

  /**
   * Make `key` the step a failure lands on, unless a step is open or one
   * already failed. For a contract call the chain's simulation refuses before
   * anything is signed, while no step is open: without this the failure would
   * land on the approval before it, which passed.
   */
  pinFailure(key: string): void {
    if (this.#op.steps.some((s) => OPEN_STEP.includes(s.status) || s.status === "failed")) return;
    if (this.#step(key).status === "done") return;
    this.at(key);
  }

  /** Close `key` with the transaction that settled it; its detail defaults to the ledger. */
  confirmed(key: string, sent: { hash?: string; ledger?: number }, patch?: Partial<StepSpec>): void {
    const s = this.#step(key);
    if (s.status === "pending") this.at(key);
    this.done(key, {
      detail: sent.ledger ? `ledger ${sent.ledger}` : undefined,
      ...patch,
      tx: sent.hash ? { hash: sent.hash, ledger: sent.ledger } : undefined,
    });
  }

  /**
   * Wait for Approve or Reject on step `key`, unless auto-approve is on.
   * `byRule` passes it at once, drawn without buttons (a rule that needs no
   * person, such as a self-deposit).
   *
   * @throws {@link DecisionRejectedError} on Reject.
   */
  async decision(key: string, opts: { byRule?: boolean; patch?: Partial<StepSpec> } = {}): Promise<void> {
    this.at(key, opts.patch);
    const s = this.#step(key);
    if (opts.byRule || this.#ops.autoApprove || this.#op.autoApprove) {
      this.done(key, { approval: { outcome: opts.byRule ? "by-rule" : "auto" } });
      return;
    }
    const wait = this.#ops._waitDecision(this.#op, key);
    s.status = "waiting";
    s.approval = {};
    this.#ops._changed(this.#op);
    const { ok, reason, auto } = await wait;
    if (!ok) {
      Object.assign(s, { status: "failed", endedAt: now(), approval: { outcome: "rejected" }, error: reason ?? "rejected" });
      this.#ops._changed(this.#op);
      throw new DecisionRejectedError(s.title ?? s.label, reason);
    }
    this.done(key, { approval: { outcome: auto ? "auto" : "manual" } });
  }

  /**
   * Custody for `account`, its request drawn on step `approval`, every
   * signature listed on step `signed`, and step `submitted` active from the
   * moment a transaction is signed until the body confirms it.
   */
  signFor(account: AccountName, steps: SignSteps): SignFor {
    return async (spec, fn) => {
      let requestId: string | undefined;
      try {
        return await this.#custody.withSignature(
          account,
          {
            ...spec,
            autoApprove: spec.autoApprove || this.#op.autoApprove,
            onCreated: (id) => {
              requestId = id;
              spec.onCreated?.(id);
              this.at(steps.approval, {});
              this.#step(steps.approval).approval = { requestId: id };
              this.#ops._changed(this.#op);
            },
            onPending: () => {
              spec.onPending?.();
              const s = this.#step(steps.approval);
              s.status = "waiting";
              this.#ops._changed(this.#op);
            },
          },
          (session) => {
            const mode = this.#custody.request(session.requestId)?.approval ?? "not-required";
            this.done(steps.approval, { approval: { requestId: session.requestId, outcome: mode } });
            return fn(steps.signed || steps.submitted ? this.#watch(session, steps) : session);
          },
        );
      } catch (e) {
        // Only this request's own rejection: a request nested inside it (a
        // second signer of the same transaction) fails this one too.
        if (e instanceof RequestRejectedError && requestId && e.request.id === requestId) {
          const s = this.#step(steps.approval);
          Object.assign(s, {
            status: "failed",
            endedAt: now(),
            approval: { requestId, outcome: "rejected" },
            error: e.message,
          });
          this.#ops._changed(this.#op);
        }
        throw e;
      }
    };
  }

  /** `session`, with each signature noted on the operation's steps. */
  #watch(session: SigningSession, steps: SignSteps): SigningSession {
    const note = (kind: StepSignature["kind"]) => {
      if (steps.signed) {
        const s = this.#step(steps.signed);
        s.signatures = [...(s.signatures ?? []), { account: session.account, kind }];
        if (s.status === "pending") this.at(steps.signed);
      }
      if (kind === "transaction" && steps.submitted && this.#step(steps.submitted).status === "pending") {
        this.at(steps.submitted);
      }
      this.#ops._changed(this.#op);
    };
    return {
      requestId: session.requestId,
      account: session.account,
      address: session.address,
      signTransaction: (tx) => {
        const out = session.signTransaction(tx);
        note("transaction");
        return out;
      },
      signer: {
        publicKey: session.signer.publicKey,
        sign: async (xdr) => {
          const out = await session.signer.sign(xdr);
          note("transaction");
          return out;
        },
      },
      signAuthEntry: async (entry, validUntil, passphrase) => {
        const out = await session.signAuthEntry(entry, validUntil, passphrase);
        note("authorization");
        return out;
      },
      authSigner: {
        address: session.authSigner.address,
        authorize: async (entry, validUntil, passphrase) => {
          const out = await session.authSigner.authorize(entry, validUntil, passphrase);
          note("authorization");
          return out;
        },
      },
    };
  }
}

/**
 * The three steps of one transaction signed through custody: `account`'s
 * approval, the signature, and Stellar confirming it. Map them with
 * {@link SIGNED}.
 */
export function signedSteps(account: AccountName, confirmed: string): StepSpec[] {
  const label = ACCOUNTS[account].label;
  return [
    { key: "approval", lane: "custody", label: `${label} · Custody approval`, title: `Signature request · ${label}` },
    { key: "signed", lane: "custody", label: "Signed" },
    { key: "confirmed", lane: "stellar", label: "Confirmed", title: confirmed },
  ];
}

/** {@link signedSteps}' keys, for {@link Op.signFor}. */
export const SIGNED = { approval: "approval", signed: "signed", submitted: "confirmed" } as const;

/** "approved by hand" etc., for an approval step's outcome. */
export const OUTCOME_LABEL: Record<ApprovalOutcome, string> = {
  manual: "approved by hand",
  auto: "auto-approved",
  "not-required": "no approval needed",
  rejected: "rejected",
  "by-rule": "approved by rule",
};

/** "transaction (Ops)", "authorization (Compliance), transaction (Treasury)"; counts repeats. */
export function signaturesText(sigs: StepSignature[]): string {
  const counts = new Map<string, number>();
  for (const s of sigs) {
    const k = `${s.kind}|${s.account}`;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return [...counts]
    .map(([k, n]) => {
      const [kind, account] = k.split("|") as [StepSignature["kind"], AccountName];
      return `${n > 1 ? `${n} ${kind}s` : kind} (${ACCOUNTS[account].label})`;
    })
    .join(", ");
}
