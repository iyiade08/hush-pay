/**
 * Compliance: the token's approver and designated auditor.
 *
 * It keeps the SDK's `AuditorEngine` over the token's events, decrypting every
 * amount and balance with the audit key, and decides each approval the token
 * asks of it:
 *
 *   - deposit: the page offers self-deposits only, which leave the holder's
 *     total unchanged, so Compliance signs them by rule.
 *   - confidential_transfer of `x` to `h`: it decrypts `x` from the pending
 *     payload's auditor channels and approves iff
 *     `classic(h) + spendable(h) + receiving(h) + x ≤ max_balance(h)`.
 *     A recipient with no cap (Treasury) passes.
 *
 * A refusal throws {@link ComplianceRefusedError} with the arithmetic, before
 * anything is signed, so the transfer is never submitted. An approval is
 * signed through custody for Compliance's account: a self-deposit by rule,
 * with no button, a transfer once custody's approval of Compliance's request
 * (the person's decision, or auto-approve) comes.
 *
 * The decrypted amount can be trusted before any proof exists: the approval
 * binds the exact payload, and the proof that has to accompany it constrains
 * the auditor channels to encrypt the transferred amount to the recipient's
 * registry key.
 *
 * It also decides and builds the clawback the Issuer submits: it checks the
 * amount against the frozen account's balance, which only it can read, and
 * proves the seizure from the openings the engine keeps.
 */

import {
  AuditorEngine,
  auditTransferRecipientChannel,
  auditTransferSenderChannel,
  describeApproval,
  parseAuditorState,
  serializeAuditorState,
  type Approval,
  type AuditorState,
  type AuditorStore,
  type AuthSigner,
  type ChainClient,
  type ClawbackWitness,
} from "stellar-confidential-token-sdk";

import { units } from "./text";
import type { SignFor } from "./custody";
import type { ProverFor } from "./holder";
import { AUDITOR_ID } from "./network";
import type { KV } from "./storage";

const MAX_AMOUNT = 1n << 127n;

/** An {@link AuditorStore} over the space's {@link KV}. */
export class KvAuditorStore implements AuditorStore {
  constructor(
    private readonly kv: KV,
    private readonly key: string,
  ) {}
  async load(): Promise<AuditorState | null> {
    const raw = this.kv.getItem(this.key);
    return raw ? parseAuditorState(raw) : null;
  }
  async save(state: AuditorState): Promise<void> {
    this.kv.setItem(this.key, serializeAuditorState(state));
  }
}

/** One holder's position as Compliance sees it, in stroops. */
export interface Holding {
  address: string;
  classic: bigint;
  /** Null while the engine holds no opening (it never saw the account register). */
  spendable: bigint | null;
  receiving: bigint | null;
  /** Null: no cap. */
  cap: bigint | null;
}

export interface ApprovalDecision {
  /** An approval the token asks for, or a clawback the Issuer asks Compliance to prove. */
  operation: Approval["operation"] | "clawback";
  /** For a clawback: the account seized from. */
  from: string;
  /** For a clawback: where the seized amount settles. */
  to: string;
  /** Decrypted for a transfer, public for a deposit or clawback; null if it did not decrypt. */
  amount: bigint | null;
  ok: boolean;
  /** `balance`: a clawback within the account's balance in the token. */
  rule: "self-deposit" | "no-cap" | "cap" | "balance" | "refused";
  /** One line, with the arithmetic for the cap and balance rules. */
  reason: string;
  /** The recipient before the credit (cap rule), the account before the seizure (clawback). */
  holding?: Holding;
}

/** A holder's total across both layers against its cap. Stroops. */
export interface CapStanding {
  classic: bigint;
  /** Spendable + received in the token; 0 when not registered; null when Compliance cannot open it. */
  confidential: bigint | null;
  /** Null when the confidential side is unknown. */
  total: bigint | null;
  cap: bigint | null;
  /** Over its cap; on the classic balance alone while the confidential side is unknown. */
  over: boolean;
}

/**
 * `classic + spendable + received` against `cap`. `audited` is the token
 * side as Compliance opens it: absent for a holder with no account in the
 * token, a null side for one it cannot open.
 */
export function capStanding(
  classic: bigint,
  audited: { spendable: bigint | null; receiving: bigint | null } | undefined,
  cap: bigint | null,
): CapStanding {
  const confidential = !audited
    ? 0n
    : audited.spendable === null || audited.receiving === null
      ? null
      : audited.spendable + audited.receiving;
  const total = confidential === null ? null : classic + confidential;
  return { classic, confidential, total, cap, over: cap !== null && (total ?? classic) > cap };
}

export class ComplianceRefusedError extends Error {
  constructor(readonly decision: ApprovalDecision) {
    super(`Compliance refused: ${decision.reason}`);
    this.name = "ComplianceRefusedError";
  }
}

export interface ComplianceConfig {
  /** The space's token client. */
  client: ChainClient;
  /** Compliance's account: the token's approver. */
  address: string;
  /** The audit secret `k`, from custody. */
  auditSecret: bigint;
  store: AuditorStore;
  /** The token's deploy ledger. */
  fromLedger: number;
  /** `max_balance(h)` in stroops, or null for no cap. */
  cap: (address: string) => bigint | null;
  /** `h`'s classic balance of the asset, in stroops. */
  classicBalance: (address: string) => Promise<bigint>;
  /** Custody, for Compliance's account. */
  sign: SignFor;
  provers: ProverFor;
  /** Display name for an address, in reasons. */
  name?: (address: string) => string;
  /** Every decision, approved or not, as it is made. */
  onDecision?: (d: ApprovalDecision) => void;
}

/** Per operation: where Compliance's signature is drawn, and hooks on its decision. */
export interface ApproverOptions {
  /** Custody for Compliance's account, in place of the configured one. */
  sign?: SignFor;
  /** The token asked for an approval; the decision follows (a sync for the cap rule). */
  onAsked?: (a: Approval) => void;
  /** The decision, before anything is signed or refused. */
  onDecision?: (d: ApprovalDecision) => void;
}

export class Compliance {
  readonly engine: AuditorEngine;
  readonly address: string;
  readonly #c: ComplianceConfig;
  /** The last sync queued; each sync starts after the one before it ends. */
  #syncs: Promise<unknown> = Promise.resolve();

  constructor(cfg: ComplianceConfig) {
    this.#c = cfg;
    this.address = cfg.address;
    this.engine = new AuditorEngine({
      client: cfg.client,
      store: cfg.store,
      auditorId: AUDITOR_ID,
      keys: [cfg.auditSecret],
      fromLedger: cfg.fromLedger,
    });
  }

  #name(a: string): string {
    return this.#c.name?.(a) ?? `${a.slice(0, 4)}…${a.slice(-4)}`;
  }

  /**
   * Replay the token's events since the last sync into the engine's openings.
   * Syncs run one after another, each starting after the call: two at once
   * would each replay from the same stored cursor, and one that started
   * before an event landed must not stand in for a decision made after it.
   */
  sync(): Promise<AuditorState> {
    const p = this.#syncs.catch(() => {}).then(() => this.engine.sync());
    this.#syncs = p;
    return p;
  }

  /** `address`'s holding as of the last {@link sync}, plus its live classic balance. */
  async holding(address: string): Promise<Holding> {
    const acct = await this.engine.account(address);
    return {
      address,
      classic: await this.#c.classicBalance(address),
      spendable: acct?.spendable?.v ?? null,
      receiving: acct?.receiving?.v ?? null,
      cap: this.#c.cap(address),
    };
  }

  /** Decide an approval. Syncs first when the rule needs balances. */
  async decide(a: Approval): Promise<ApprovalDecision> {
    const base = { operation: a.operation, from: a.from, to: a.to };
    const refuse = (reason: string, amount: bigint | null = null): ApprovalDecision => ({
      ...base,
      amount,
      ok: false,
      rule: "refused",
      reason,
    });
    if (a.token !== this.#c.client.cfg.contracts.token) return refuse(`not this space's token (${a.token})`);
    if (a.approver !== this.address) return refuse(`asks ${a.approver}, not Compliance`);

    if (a.operation === "deposit") {
      if (a.from !== a.to) {
        return refuse(`a deposit from ${this.#name(a.from)} into ${this.#name(a.to)}: only self-deposits`, a.amount);
      }
      return {
        ...base,
        amount: a.amount,
        ok: true,
        rule: "self-deposit",
        reason: `self-deposit of ${units(a.amount)} by ${this.#name(a.to)}: its total is unchanged`,
      };
    }

    if (a.operation !== "confidential_transfer") return refuse(`${a.operation} is not offered in this space`);

    const k = this.#c.auditSecret;
    const r = auditTransferRecipientChannel(k, a.payload);
    const s = auditTransferSenderChannel(k, a.payload);
    if (r.amount >= MAX_AMOUNT || r.amount !== s.amount) {
      return refuse("the amount does not decrypt under the audit key");
    }
    const x = r.amount;
    const cap = this.#c.cap(a.to);
    if (cap === null) {
      return {
        ...base,
        amount: x,
        ok: true,
        rule: "no-cap",
        reason: `${units(x)} to ${this.#name(a.to)}, which has no cap`,
      };
    }

    await this.sync();
    const h = await this.holding(a.to);
    if (h.spendable === null || h.receiving === null) {
      return { ...refuse(`cannot open ${this.#name(a.to)}'s confidential balance, so the cap cannot be checked`, x), holding: h };
    }
    const total = h.classic + h.spendable + h.receiving + x;
    const ok = total <= cap;
    const sum = [h.classic, h.spendable, h.receiving, x].map(units).join(" + ") + ` = ${units(total)}`;
    return {
      ...base,
      amount: x,
      ok,
      rule: ok ? "cap" : "refused",
      // Classic + spendable + received + this transfer.
      reason: `${this.#name(a.to)}: ${sum} ${ok ? "≤" : ">"} cap ${units(cap)}`,
      holding: h,
    };
  }

  /**
   * The {@link AuthSigner} holders pass for the token's approval. It decodes
   * the entry it is asked to sign (never trusting what the caller says the
   * operation is), decides, and on approval signs through custody: a
   * self-deposit by rule, with no button (plan decision 1), a transfer after
   * custody's approval of Compliance's request, which is the person's
   * decision.
   *
   * @throws {ComplianceRefusedError} when the rule fails; nothing is signed.
   * @throws `ApprovalEntryError` for an entry that is not an approval.
   */
  approver(opts: ApproverOptions = {}): AuthSigner {
    const sign = opts.sign ?? this.#c.sign;
    return {
      address: this.address,
      authorize: async (entry, validUntilLedger, networkPassphrase) => {
        const approval = describeApproval(entry);
        opts.onAsked?.(approval);
        const d = await this.decide(approval);
        this.#c.onDecision?.(d);
        opts.onDecision?.(d);
        if (!d.ok) throw new ComplianceRefusedError(d);
        const amount = d.amount === null ? "?" : units(d.amount);
        const what =
          approval.operation === "deposit"
            ? `deposit ${amount} into ${this.#name(approval.to)}`
            : `${this.#name(approval.from)} → ${this.#name(approval.to)}: ${amount}`;
        return sign(
          {
            summary: `Compliance approves ${what}`,
            items: [`authorization · ${approval.operation} · ${d.reason}`],
            byRule: d.rule === "self-deposit" ? d.reason : undefined,
          },
          (session) => session.signAuthEntry(entry, validUntilLedger, networkPassphrase),
        );
      },
    };
  }

  /**
   * Whether `amount` can be seized from `account`: a clawback merges the
   * received balance into the spendable one and takes `amount` from the sum,
   * so it has to fit in spendable + received. Only Compliance can read that
   * sum; the Issuer asks blind. Syncs first.
   */
  async decideClawback(p: { account: string; amount: bigint; destination: string }): Promise<ApprovalDecision> {
    const base = { operation: "clawback" as const, from: p.account, to: p.destination, amount: p.amount };
    const who = this.#name(p.account);
    await this.sync();
    const h = await this.holding(p.account);
    if (h.spendable === null || h.receiving === null) {
      return {
        ...base,
        ok: false,
        rule: "refused",
        reason: `cannot open ${who}'s balance in the token, so no proof can be built`,
        holding: h,
      };
    }
    const held = h.spendable + h.receiving;
    const ok = p.amount <= held;
    const sum = `${units(h.spendable)} + ${units(h.receiving)} = ${units(held)}`;
    return {
      ...base,
      ok,
      rule: ok ? "balance" : "refused",
      // Spendable + received, against the seizure.
      reason: ok
        ? `${who} holds ${sum} in the token; seizing ${units(p.amount)} leaves ${units(held - p.amount)}`
        : `${who} holds ${sum} in the token, less than ${units(p.amount)}`,
      holding: h,
    };
  }

  /**
   * The clawback proof for seizing `amount` from the frozen `account`, settled
   * to `destination` (the Issuer, which burns it). The Issuer submits it with
   * the same three values (`admin.clawback`).
   */
  async clawbackProof(p: { account: string; amount: bigint; destination: string }): Promise<{
    proof: Uint8Array;
    witness: ClawbackWitness;
  }> {
    await this.sync();
    const witness = await this.engine.clawbackWitness(p);
    const { proof } = await this.#c.provers("clawback").prove(witness.inputs);
    return { proof, witness };
  }
}
