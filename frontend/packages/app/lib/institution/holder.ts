/**
 * A holder's side of the confidential token (Treasury, Client A, Client B):
 * register, deposit, merge, transfer and withdraw, each signed through
 * custody.
 *
 * Proofs are built before custody is asked, so a request waiting for Approve
 * already carries everything it will sign. The holder's `sk` comes from
 * custody (`keysFor(name, token)`); the account key never leaves it.
 *
 * Deposits and transfers credit a confidential account, so the token also
 * requires its approver's authorization: the caller passes Compliance's
 * {@link AuthSigner} (`compliance.ts`), which `ChainClient.invoke` asks after
 * the first simulation, inside this holder's approved custody session.
 *
 * The page offers deposits and withdrawals to the holder's own account only:
 * a self-deposit leaves the holder's total unchanged, and a withdrawal to
 * another account would be a payment no approver sees.
 */

import {
  StateDivergedError,
  StateEngine,
  bigintReplacer,
  buildRegisterWitness,
  buildTransferWitness,
  buildWithdrawWitness,
  deriveKeys,
  reviveState,
  submitDeposit,
  submitMerge,
  submitRegister,
  submitTransfer,
  submitWithdraw,
  type AccountState,
  type AuthSigner,
  type ChainClient,
  type CircuitProver,
  type InvokeResult,
  type KeyPair,
  type StateStore,
  type RegisterWitness,
  type TransferWitness,
  type WithdrawWitness,
} from "stellar-confidential-token-sdk";

import { units } from "./text";
import type { SignFor } from "./custody";
import { AUDITOR_ID } from "./network";
import type { KV } from "./storage";

/** The circuits the space proves. */
export type SpaceCircuit = "register" | "transfer" | "withdraw" | "clawback";

/** What the space needs of a prover. */
export type Prover = Pick<CircuitProver, "prove">;

/** A prover per circuit: `loadCircuit` in Node, the bundled artifacts in the browser. */
export type ProverFor = (name: SpaceCircuit) => Prover;

/** A {@link StateStore} over the space's {@link KV}, one key per holder. */
export class KvStateStore implements StateStore {
  constructor(
    private readonly kv: KV,
    private readonly prefix: string,
  ) {}
  async load(address: string): Promise<AccountState | null> {
    const raw = this.kv.getItem(this.prefix + address);
    return raw ? reviveState(JSON.parse(raw)) : null;
  }
  async save(state: AccountState): Promise<void> {
    this.kv.setItem(this.prefix + state.address, JSON.stringify(state, bigintReplacer));
  }
}

export interface HolderConfig {
  /** The space's token client (`deploy.ts::confidentialClient`). */
  client: ChainClient;
  /** For request summaries: "Treasury". */
  label: string;
  address: string;
  /** From custody's `keysFor(name, token).confidential`. */
  sk: bigint;
  addrF: bigint;
  store: StateStore;
  /** The token's deploy ledger. */
  fromLedger: number;
  provers: ProverFor;
  /** Custody, for this holder's account (`custody.signFor(name)`). */
  sign: SignFor;
}

export interface Balances {
  registered: boolean;
  /** Stroops. */
  spendable: bigint;
  /** Stroops, credited since the last merge. */
  receiving: bigint;
}

/** A register proof, built before custody is asked. */
export interface PreparedRegister {
  witness: RegisterWitness;
  proof: Uint8Array;
}

/** A transfer proof, built before custody is asked. */
export interface PreparedTransfer {
  to: string;
  amount: bigint;
  witness: TransferWitness;
  proof: Uint8Array;
}

/** A withdraw proof, built before custody is asked. */
export interface PreparedWithdraw {
  amount: bigint;
  witness: WithdrawWitness;
  proof: Uint8Array;
}

/** Per call: custody for this holder's account, in place of the configured one (the tracker maps it onto steps). */
export interface SignOpt {
  sign?: SignFor;
}

export class Holder {
  readonly keys: KeyPair;
  readonly engine: StateEngine;
  readonly address: string;
  readonly label: string;
  readonly #c: HolderConfig;

  constructor(cfg: HolderConfig) {
    this.#c = cfg;
    this.address = cfg.address;
    this.label = cfg.label;
    this.keys = deriveKeys(cfg.sk, cfg.addrF);
    this.engine = new StateEngine({
      client: cfg.client,
      store: cfg.store,
      keys: this.keys,
      address: cfg.address,
      fromLedger: cfg.fromLedger,
    });
  }

  #sign(o: SignOpt): SignFor {
    return o.sign ?? this.#c.sign;
  }

  /** Replay events since the last sync and check the result against the chain. */
  async balances(): Promise<Balances> {
    const s = await this.engine.sync();
    return { registered: s.registered, spendable: s.spendable.v, receiving: s.receiving.v };
  }

  /**
   * Sync, then the spendable opening to prove from, re-checked against the
   * chain. A receiving-side divergence does not block it: withdraw and
   * transfer open `C_spend` alone.
   */
  async #spendable(): Promise<{ v: bigint; r: bigint }> {
    try {
      await this.engine.sync();
    } catch (e) {
      if (!(e instanceof StateDivergedError && e.report.spendableOk)) throw e;
    }
    return this.engine.spendableForProof();
  }

  /** Register under the designated auditor. The holder must be allowed by the Issuer first. */
  async register(o: SignOpt = {}): Promise<InvokeResult> {
    return this.sendRegister(await this.proveRegister(), o);
  }

  async proveRegister(): Promise<PreparedRegister> {
    const witness = buildRegisterWitness(this.keys, this.address);
    const { proof } = await this.#c.provers("register").prove(witness.inputs);
    return { witness, proof };
  }

  sendRegister(p: PreparedRegister, o: SignOpt = {}): Promise<InvokeResult> {
    const { client, address } = this.#c;
    return this.#sign(o)(
      { summary: `Register ${this.label} in the confidential token`, items: ["register · proof of key ownership"] },
      (s) => submitRegister(client, s.signer, address, AUDITOR_ID, p.witness, p.proof),
    );
  }

  /** Move `amount` of the holder's classic balance into its own receiving balance. */
  async deposit(amount: bigint, approver: AuthSigner, o: SignOpt = {}): Promise<InvokeResult> {
    const { client, address } = this.#c;
    if (amount <= 0n) throw new Error("amount must be positive");
    return this.#sign(o)(
      { summary: `${this.label} deposits ${units(amount)} into the token`, items: ["deposit · Compliance approves by rule"] },
      (s) => submitDeposit(client, s.signer, address, address, amount, { auth: [approver] }),
    );
  }

  /** Fold the receiving balance into the spendable one. */
  async merge(o: SignOpt = {}): Promise<InvokeResult> {
    const { client, address } = this.#c;
    return this.#sign(o)({ summary: `${this.label} merges received funds`, items: ["merge"] }, (s) =>
      submitMerge(client, s.signer, address),
    );
  }

  /**
   * Pay `amount` to the registered `to`. The proof is built first; custody's
   * approval and then Compliance's follow, and the transaction is signed last.
   *
   * @param authValidLedgers how long Compliance's authorization stays valid;
   *   raise it when a person approves by hand (the SDK fixes the expiry before
   *   the approver is asked).
   */
  async transfer(
    to: string,
    amount: bigint,
    approver: AuthSigner,
    opts: SignOpt & { toLabel?: string; authValidLedgers?: number } = {},
  ): Promise<InvokeResult> {
    return this.sendTransfer(await this.proveTransfer(to, amount, opts), approver, opts);
  }

  async proveTransfer(to: string, amount: bigint, opts: { toLabel?: string } = {}): Promise<PreparedTransfer> {
    const { client } = this.#c;
    if (amount <= 0n) throw new Error("amount must be positive");
    const { v, r } = await this.#spendable();
    if (amount > v) throw new Error(`${this.label} can spend ${units(v)}, less than ${units(amount)}; merge first?`);
    const recipient = await client.confidentialBalance(to);
    if (!recipient) throw new Error(`${opts.toLabel ?? to} is not registered in the token`);
    const [kAudR, kAudS] = await Promise.all([client.auditorKey(recipient.auditorId), client.auditorKey(AUDITOR_ID)]);
    const witness = buildTransferWitness({ keys: this.keys, v, r, amount, pvkB: recipient.viewingPublicKey, kAudR, kAudS });
    const { proof } = await this.#c.provers("transfer").prove(witness.inputs);
    return { to, amount, witness, proof };
  }

  sendTransfer(
    p: PreparedTransfer,
    approver: AuthSigner,
    opts: SignOpt & { toLabel?: string; authValidLedgers?: number } = {},
  ): Promise<InvokeResult> {
    const { client, address } = this.#c;
    return this.#sign(opts)(
      {
        summary: `${this.label} transfers ${units(p.amount)} to ${opts.toLabel ?? p.to} confidentially`,
        items: ["confidential_transfer · amount hidden · Compliance approves"],
      },
      (s) =>
        submitTransfer(client, s.signer, address, p.to, p.witness, p.proof, {
          auth: [approver],
          authValidLedgers: opts.authValidLedgers,
        }),
    );
  }

  /** Move `amount` of the spendable balance back to the holder's own classic balance. */
  async withdraw(amount: bigint, o: SignOpt = {}): Promise<InvokeResult> {
    return this.sendWithdraw(await this.proveWithdraw(amount), o);
  }

  async proveWithdraw(amount: bigint): Promise<PreparedWithdraw> {
    const { client } = this.#c;
    if (amount <= 0n) throw new Error("amount must be positive");
    const { v, r } = await this.#spendable();
    if (amount > v) throw new Error(`${this.label} can spend ${units(v)}, less than ${units(amount)}; merge first?`);
    const kAudS = await client.auditorKey(AUDITOR_ID);
    const witness = buildWithdrawWitness({ keys: this.keys, v, r, amount, kAudS });
    const { proof } = await this.#c.provers("withdraw").prove(witness.inputs);
    return { amount, witness, proof };
  }

  sendWithdraw(p: PreparedWithdraw, o: SignOpt = {}): Promise<InvokeResult> {
    const { client, address } = this.#c;
    return this.#sign(o)(
      { summary: `${this.label} withdraws ${units(p.amount)} to its classic balance`, items: ["withdraw · amount public"] },
      (s) => submitWithdraw(client, s.signer, address, address, p.amount, p.witness, p.proof),
    );
  }
}
