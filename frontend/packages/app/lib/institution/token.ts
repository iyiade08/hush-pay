/**
 * The asset in the confidential layer: the permissioned token the Issuer
 * deploys over the asset's SAC, and what the participants do in it. Each
 * action is one operation the tracker draws (`operations.ts`), signed through
 * custody:
 *
 *   Issuer      deploy the token (one factory transaction); allow a
 *               holder on the allowlist; register Treasury; freeze and
 *               unfreeze a holder in the token; claw back from a frozen one.
 *   Treasury    register the clients.
 *   holders     deposit, merge, transfer, withdraw.
 *   Compliance  the token's approver: every deposit and transfer needs its
 *               authorization (`compliance.ts`). It signs a self-deposit by
 *               rule; a transfer it decrypts, checks against the recipient's
 *               cap, and then waits for Approve on its own step. For a
 *               clawback it checks the amount against the balance, waits for
 *               Approve, and builds the proof the Issuer submits.
 *
 * Registrations, transfers and withdrawals carry a proof, built in the page
 * with the holder's `sk` before custody is asked, so a request waiting for
 * Approve already holds everything it will sign.
 *
 * Who is allowed, registered and frozen, and the pool, are public reads.
 * Each holder's balances come from its own state engine, which replays the
 * token's events with its `sk` and keeps the openings in the space's storage:
 * past RPC's event retention (about seven days) that storage is their only
 * copy. Compliance's view of every holder comes the same way from its auditor
 * engine and the audit key, with the decrypted feed (`audit-feed.ts`) beside
 * it.
 */

import { Address, scValToNative } from "@stellar/stellar-sdk";
import {
  StateDivergedError,
  StateUnverifiedError,
  TOKEN_ROLES,
  allowUser,
  clawback as submitClawback,
  freezeAccount,
  hasRole,
  isAllowed,
  isFrozen,
  readComplianceConfig,
  readPermissionedConfig,
  unfreezeAccount,
  type AuthSigner,
  type ChainClient,
  type InvokeResult,
} from "stellar-confidential-token-sdk";

import { errMsg } from "../err";
import { capOf, type AssetLayer } from "./asset";
import { AuditFeed, type AuditFeedState } from "./audit-feed";
import type { Classic } from "./classic";
import { Compliance, ComplianceRefusedError, KvAuditorStore, type ApprovalDecision } from "./compliance";
import { ACCOUNTS, ACCOUNT_NAMES, HOLDERS, type AccountName, type Custody, type HolderName, type SigningSession } from "./custody";
import { DEPLOY_ITEMS, confidentialClient, deployConfidentialToken, type ConfidentialContracts } from "./deploy";
import { Holder, KvStateStore, type ProverFor } from "./holder";
import { AUDITOR_ID, INSTITUTION_FACTORY } from "./network";
import { SIGNED, signedSteps, type Op, type OperationSpec, type StepSpec } from "./operations";
import type { SpaceRecord } from "./space";
import type { KV } from "./storage";
import { short, units } from "./text";

/**
 * How long Compliance's authorization of a transfer stays valid when a person
 * approves it, in ledgers (about an hour). The SDK fixes the expiry before
 * the approver is asked, so a manual approval needs the margin.
 */
export const MANUAL_AUTH_LEDGERS = 720;

const ROLES = [TOKEN_ROLES.freezer, TOKEN_ROLES.clawback, TOKEN_ROLES.configManager] as const;

/** What the token layer needs from its space. */
export interface TokenHost {
  readonly custody: Custody;
  readonly classic: Classic;
  readonly kv: KV;
  /** The space's storage prefix. */
  readonly prefix: string;
  /** The classic layer: the asset, for the cap rule's classic balance. */
  readonly asset: AssetLayer;
  /** The space record, live; call {@link save} after changing it. */
  record(): SpaceRecord;
  save(): void;
  /** The layer's state changed: rebuild the space's view. */
  notify(): void;
  /** The space's one-at-a-time runner. */
  run<T>(spec: OperationSpec, fn: (op: Op) => Promise<T>): Promise<T>;
  /** Provers, or null where the space was opened without them. */
  provers(): ProverFor | null;
}

/** A holder in the token, as anyone reading the chain sees it. */
export interface HolderStatus {
  /** On the allowlist. */
  allowed: boolean;
  /** Has a confidential account. */
  registered: boolean;
  /** Frozen by the Issuer in the token (not the trustline). */
  frozen: boolean;
}

/**
 * - `diverged`: the local openings do not re-commit to the chain (a missed
 *   event); a diverged spendable side must not be proven from.
 * - `unverified`: no balance read lined up with the synced ledger (a busy
 *   account or a lagging RPC node); read again.
 */
export type BalanceHealth = "ok" | "diverged" | "unverified";

/** A holder's own view of its balances, from its `sk`. Stroops. */
export interface HolderBalance {
  spendable: bigint;
  /** Credited since the last merge. */
  receiving: bigint;
  syncedLedger: number;
  health: BalanceHealth;
  at: string;
}

/** The token's configuration, read once from the chain. */
export interface TokenConfig {
  auditorId: number;
  approver: string | null;
  policy: string | null;
  sacPassthrough: boolean;
  /** The roles the Issuer holds, of freezer, clawback, config_manager. */
  issuerRoles: string[];
}

/** A holder's account in the token as Compliance opens it, in stroops; a null side it cannot open. */
export interface AuditedBalance {
  spendable: bigint | null;
  receiving: bigint | null;
}

/** What Compliance reads in the token with its audit key. */
export interface ComplianceState {
  /**
   * Per holder with an account: its balances as Compliance opens them; null
   * when its engine never saw the registration (before RPC's retention).
   */
  audited: Partial<Record<HolderName, AuditedBalance | null>>;
  /** The engine's last synced ledger. */
  syncedLedger?: number;
  at?: string;
  /** Every event of the token, decrypted. */
  feed: AuditFeedState;
  syncing: boolean;
  error?: string;
}

const NO_FEED: AuditFeedState = { lines: [], syncing: false };

export interface TokenState {
  /** Set once the deploy finished. */
  contracts: ConfidentialContracts | null;
  /** What an unfinished deploy created; it resumes from there. */
  deploying: Partial<ConfidentialContracts> | null;
  config: TokenConfig | null;
  /** The token's balance of the asset: what was deposited and not yet withdrawn or clawed back. Public. */
  pool: bigint | null;
  /** Per holder with an account; absent until read. */
  holders: Partial<Record<HolderName, HolderStatus>>;
  /** Per registered holder; absent until read. */
  balances: Partial<Record<HolderName, HolderBalance>>;
  balanceErrors: Partial<Record<HolderName, string>>;
  /** Holders whose balances are being read. */
  syncing: readonly HolderName[];
  compliance: ComplianceState;
  refreshedAt?: string;
  error?: string;
}

function now(): string {
  return new Date().toISOString();
}

/**
 * Run a contract call; a failure while no step is open (the chain's
 * simulation refused it, before anything was signed) lands on the Stellar
 * step `key`, not on the approval that passed before it.
 */
async function onChain<T>(op: Op, key: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (e) {
    op.pinFailure(key);
    throw e;
  }
}

function seconds(t0: number): string {
  return `${((Date.now() - t0) / 1000).toFixed(1)} s`;
}

export class TokenLayer {
  readonly #h: TokenHost;
  #client: ChainClient | null = null;
  #compliance: Compliance | null = null;
  #auditFeed: AuditFeed | null = null;
  #audited: ComplianceState["audited"] = {};
  #auditedLedger?: number;
  #auditedAt?: string;
  #auditError?: string;
  #auditSync: Promise<void> | null = null;
  readonly #holders = new Map<HolderName, Holder>();
  #config: TokenConfig | null = null;
  #pool: bigint | null = null;
  #status: Partial<Record<HolderName, HolderStatus>> = {};
  #balances: Partial<Record<HolderName, HolderBalance>> = {};
  #balanceErrors: Partial<Record<HolderName, string>> = {};
  readonly #syncing = new Map<HolderName, Promise<void>>();
  #refreshedAt?: string;
  #error?: string;
  #state: TokenState;

  constructor(host: TokenHost) {
    this.#h = host;
    this.#state = this.#build();
  }

  // -- observation -------------------------------------------------------------

  /** Immutable, replaced on every change. */
  state = (): TokenState => this.#state;

  #build(): TokenState {
    return {
      contracts: this.contracts,
      deploying: this.#h.record().deploying ?? null,
      config: this.#config,
      pool: this.#pool,
      holders: { ...this.#status },
      balances: { ...this.#balances },
      balanceErrors: { ...this.#balanceErrors },
      syncing: [...this.#syncing.keys()],
      compliance: {
        audited: { ...this.#audited },
        syncedLedger: this.#auditedLedger,
        at: this.#auditedAt,
        feed: this.#auditFeed?.state() ?? NO_FEED,
        syncing: this.#auditSync !== null,
        error: this.#auditError,
      },
      refreshedAt: this.#refreshedAt,
      error: this.#error,
    };
  }

  #changed(): void {
    this.#state = this.#build();
    this.#h.notify();
  }

  /** The token's contracts, once its deploy finished. */
  get contracts(): ConfidentialContracts | null {
    const r = this.#h.record();
    const { token, auditorRegistry, allowlist } = r.contracts;
    if (!token || !auditorRegistry || !allowlist || r.deployLedger === undefined) return null;
    return { token, auditorRegistry, allowlist, deployLedger: r.deployLedger };
  }

  #need(): ConfidentialContracts {
    const c = this.contracts;
    if (!c) throw new Error("the Issuer has not deployed the confidential token yet");
    return c;
  }

  #addr(name: AccountName): string {
    const a = this.#h.custody.address(name);
    if (!a) throw new Error(`${ACCOUNTS[name].label} has no account yet`);
    return a;
  }

  #nameOf(address: string): AccountName | null {
    return ACCOUNT_NAMES.find((n) => this.#h.custody.address(n) === address) ?? null;
  }

  #label(address: string): string {
    const n = this.#nameOf(address);
    return n ? ACCOUNTS[n].label : short(address);
  }

  #provers(): ProverFor {
    const p = this.#h.provers();
    if (!p) throw new Error("this space was opened without provers");
    return p;
  }

  /** The space's client for the token, its registry and the shared verifier. */
  client(): ChainClient {
    const c = this.#need();
    this.#client ??= confidentialClient(this.#h.classic.net, c);
    return this.#client;
  }

  /** A holder's side of the token, with its `sk` from custody. */
  holder(name: HolderName): Holder {
    let h = this.#holders.get(name);
    if (h) return h;
    const c = this.#need();
    const keys = this.#h.custody.keysFor(name, c.token)?.confidential;
    if (!keys) throw new Error(`custody holds no keys for ${ACCOUNTS[name].label}`);
    h = new Holder({
      client: this.client(),
      label: ACCOUNTS[name].label,
      address: this.#addr(name),
      sk: keys.sk,
      addrF: keys.addrF,
      store: new KvStateStore(this.#h.kv, `${this.#h.prefix}state:`),
      fromLedger: c.deployLedger,
      provers: (circuit) => this.#provers()(circuit),
      sign: this.#h.custody.signFor(name),
    });
    this.#holders.set(name, h);
    return h;
  }

  /** Compliance: the token's approver and designated auditor, with the audit key from custody. */
  compliance(): Compliance {
    if (this.#compliance) return this.#compliance;
    const c = this.#need();
    const audit = this.#h.custody.keysFor("compliance")?.audit;
    if (!audit) throw new Error("custody holds no audit key for Compliance");
    const asset = this.#h.asset.asset;
    this.#compliance = new Compliance({
      client: this.client(),
      address: this.#addr("compliance"),
      auditSecret: audit.secret,
      store: new KvAuditorStore(this.#h.kv, `${this.#h.prefix}auditor`),
      fromLedger: c.deployLedger,
      cap: (a) => {
        const n = this.#nameOf(a);
        return n ? capOf(this.#h.record(), n) : null;
      },
      classicBalance: async (a) => (asset ? ((await this.#h.classic.trustline(a, asset))?.balance ?? 0n) : 0n),
      sign: this.#h.custody.signFor("compliance"),
      provers: (circuit) => this.#provers()(circuit),
      name: (a) => this.#label(a),
    });
    return this.#compliance;
  }

  /** Compliance's decrypted feed of the token's events. */
  auditFeed(): AuditFeed {
    if (this.#auditFeed) return this.#auditFeed;
    const c = this.#need();
    const audit = this.#h.custody.keysFor("compliance")?.audit;
    if (!audit) throw new Error("custody holds no audit key for Compliance");
    this.#auditFeed = new AuditFeed({
      client: this.client(),
      kv: this.#h.kv,
      key: `${this.#h.prefix}audit-feed`,
      auditSecret: audit.secret,
      fromLedger: c.deployLedger,
    });
    this.#auditFeed.onChange(() => this.#changed());
    return this.#auditFeed;
  }

  // -- reads ---------------------------------------------------------------------

  /** One holder's standing in the token, from the chain. */
  async status(name: HolderName): Promise<HolderStatus> {
    const c = this.#need();
    const client = this.client();
    const a = this.#addr(name);
    const [allowed, acct, frozen] = await Promise.all([
      isAllowed(client, c.allowlist, a),
      client.confidentialBalance(a),
      isFrozen(client, c.token, a),
    ]);
    return { allowed, registered: acct !== null, frozen };
  }

  /**
   * Read the token's configuration (once), the pool and each holder's
   * standing, then each registered holder's balances. Errors are kept in the
   * state, not thrown.
   */
  async refresh(): Promise<void> {
    const c = this.contracts;
    if (!c) return;
    try {
      const named = HOLDERS.filter((n) => this.#h.custody.has(n));
      const [config, pool, statuses] = await Promise.all([
        this.#config ?? this.#readConfig(c),
        this.#readPool(c),
        Promise.all(named.map((n) => this.status(n))),
      ]);
      this.#config = config;
      this.#pool = pool;
      this.#status = Object.fromEntries(named.map((n, i) => [n, statuses[i]]));
      this.#refreshedAt = now();
      this.#error = undefined;
    } catch (e) {
      this.#error = errMsg(e);
    }
    this.#changed();
    await Promise.all([this.syncBalances(), this.syncCompliance()]);
  }

  async #readConfig(c: ConfidentialContracts): Promise<TokenConfig> {
    const client = this.client();
    const issuer = this.#addr("issuer");
    const [pc, cc, roles] = await Promise.all([
      readPermissionedConfig(client, c.token),
      readComplianceConfig(client, c.token),
      Promise.all(ROLES.map((r) => hasRole(client, c.token, issuer, r))),
    ]);
    return {
      auditorId: pc?.auditorId ?? AUDITOR_ID,
      approver: pc?.approver ?? null,
      policy: cc?.policy ?? null,
      sacPassthrough: cc?.sacPassthrough ?? false,
      issuerRoles: ROLES.filter((_, i) => roles[i]),
    };
  }

  async #readPool(c: ConfidentialContracts): Promise<bigint | null> {
    const sac = this.#h.record().contracts.sac;
    if (!sac) return null;
    const v = await this.client().simulate(sac, "balance", [new Address(c.token).toScVal()]);
    return BigInt(scValToNative(v) as bigint);
  }

  /** Every registered holder's balances, from its own state engine. */
  async syncBalances(): Promise<void> {
    if (!this.contracts) return;
    const names = HOLDERS.filter((n) => this.#status[n]?.registered);
    await Promise.all(names.map((n) => this.syncBalance(n)));
  }

  /**
   * `name`'s balances: replay the token's events since the last sync with its
   * `sk`, then check the openings against the chain. A divergence or an
   * unverifiable read is reported in the health, with the saved balances. One
   * sync per holder at a time; a second call joins the first.
   */
  syncBalance(name: HolderName): Promise<void> {
    let p = this.#syncing.get(name);
    if (p) return p;
    p = this.#syncOne(name).finally(() => {
      this.#syncing.delete(name);
      this.#changed();
    });
    this.#syncing.set(name, p);
    this.#changed();
    return p;
  }

  async #syncOne(name: HolderName): Promise<void> {
    try {
      const h = this.holder(name);
      let health: BalanceHealth = "ok";
      let s;
      try {
        s = await h.engine.sync();
      } catch (e) {
        if (e instanceof StateDivergedError) health = "diverged";
        else if (e instanceof StateUnverifiedError) health = "unverified";
        else throw e;
        s = await h.engine.current();
      }
      this.#balances[name] = {
        spendable: s.spendable.v,
        receiving: s.receiving.v,
        syncedLedger: s.syncedLedger,
        health,
        at: now(),
      };
      delete this.#balanceErrors[name];
    } catch (e) {
      this.#balanceErrors[name] = errMsg(e);
    }
  }

  /**
   * Compliance's view: replay the token's events into its auditor engine and
   * its feed, then each holder's balances as it opens them. Every refresh
   * runs it, whatever role is shown, so the openings a clawback proof needs
   * stay current within RPC's retention. One at a time; a second call joins
   * the first. Errors are kept in the state.
   */
  syncCompliance(): Promise<void> {
    if (!this.contracts) return Promise.resolve();
    if (!this.#auditSync) {
      this.#auditSync = this.#syncCompliance().finally(() => {
        this.#auditSync = null;
        this.#changed();
      });
      this.#changed();
    }
    return this.#auditSync;
  }

  async #syncCompliance(): Promise<void> {
    try {
      const comp = this.compliance();
      const [state] = await Promise.all([comp.sync(), this.auditFeed().sync()]);
      const audited: ComplianceState["audited"] = {};
      for (const n of HOLDERS) {
        const a = this.#h.custody.address(n);
        if (!a) continue;
        const acct = state.accounts[a];
        if (acct) audited[n] = { spendable: acct.spendable?.v ?? null, receiving: acct.receiving?.v ?? null };
        else if (this.#status[n]?.registered) audited[n] = null;
      }
      this.#audited = audited;
      this.#auditedLedger = state.syncedLedger;
      this.#auditedAt = now();
      this.#auditError = undefined;
    } catch (e) {
      this.#auditError = errMsg(e);
    }
  }

  // -- the Issuer ------------------------------------------------------------------

  /**
   * Deploy the token through the factory, in one transaction the Issuer
   * signs: the space's auditor registry with Compliance's audit key, the
   * allowlist, the permissioned token over the asset's SAC with Compliance as
   * approver, the Issuer's three roles, and the SAC's authorization of the
   * token.
   */
  deploy(): Promise<void> {
    const code = this.#h.record().assetCode;
    return this.#h.run(
      {
        title: "Deploy the confidential token",
        layer: "confidential",
        initiator: "issuer",
        steps: [
          {
            key: "request",
            lane: "initiator",
            label: "Request",
            title: "Deploy the confidential token",
            detail: `permissioned profile over the ${code} SAC: Compliance audits every account and approves every credit`,
          },
          ...signedSteps(
            "issuer",
            `Factory deploy_permissioned_token · registry, allowlist and token, roles, SAC authorization`,
          ),
        ],
      },
      async (op) => {
        const r = this.#h.record();
        if (this.contracts) throw new Error("the token is already deployed");
        const sac = r.contracts.sac;
        if (!sac) throw new Error(`deploy the ${code} SAC first, from the classic panel`);
        const approver = this.#addr("compliance");
        const auditPublicKey = this.#h.custody.auditPublicKey("compliance");
        if (!auditPublicKey) throw new Error("custody holds no audit key for Compliance");

        const { contracts: out, sent } = await onChain(op, "confirmed", () =>
          op.signFor("issuer", SIGNED)(
            {
              summary: "Deploy the confidential token",
              items: [`deploy_permissioned_token on the factory ${short(INSTITUTION_FACTORY)}:`, ...DEPLOY_ITEMS],
            },
            (session) =>
              deployConfidentialToken({
                ledger: this.#h.classic,
                session,
                sac,
                approver,
                auditPublicKey,
                done: r.deploying,
                onPending: (p) => {
                  r.deploying = p;
                  this.#h.save();
                },
              }),
          ),
        );
        const detail = `token ${short(out.token)} · registry ${short(out.auditorRegistry)} · allowlist ${short(out.allowlist)}`;
        if (sent) op.confirmed("confirmed", sent, { detail });
        else op.skip("confirmed", `already on the ledger · ${detail}`);
        r.contracts = { ...r.contracts, token: out.token, auditorRegistry: out.auditorRegistry, allowlist: out.allowlist };
        r.deployLedger = out.deployLedger;
        delete r.deploying;
        this.#h.save();
      },
    );
  }

  /** Put `name` on the allowlist: only allowed accounts may register, send or receive. */
  allow(name: HolderName): Promise<void> {
    const label = ACCOUNTS[name].label;
    return this.#adminTx({
      title: `Allow ${label} in the token`,
      detail: "the allowlist policy: the token refuses any account not on it",
      confirmed: `allow · ${label} on the allowlist`,
      items: [`allowlist allow · ${label}`],
      already: async () => ((await this.status(name)).allowed ? "already allowed" : null),
      call: (s, c) => allowUser(this.client(), s.signer, c.allowlist, this.#addr(name), s.address),
    });
  }

  /** Freeze (`true`) or unfreeze `name` in the token. Its trustline is untouched. */
  setFrozen(name: HolderName, frozen: boolean): Promise<void> {
    const label = ACCOUNTS[name].label;
    return this.#adminTx({
      title: `${frozen ? "Freeze" : "Unfreeze"} ${label} in the token`,
      detail: frozen
        ? "the token refuses every operation that names it; its trustline is untouched. A clawback in the token needs it."
        : `${label} may use the token again`,
      confirmed: `${frozen ? "freeze" : "unfreeze"} · ${label}`,
      items: [`${frozen ? "freeze" : "unfreeze"} · ${label}`],
      already: async () => {
        const st = await this.status(name);
        if (frozen && !st.registered) throw new Error(`${label} is not registered in the token`);
        return st.frozen === frozen ? `already ${frozen ? "frozen" : "unfrozen"}` : null;
      },
      call: (s, c) =>
        (frozen ? freezeAccount : unfreezeAccount)(this.client(), s.signer, c.token, this.#addr(name), s.address),
    });
  }

  /** One contract call by the Issuer: request, its approval, signature, ledger. */
  #adminTx(p: {
    title: string;
    detail: string;
    confirmed: string;
    items: string[];
    /** Why nothing needs doing, read from the chain; null to go ahead. */
    already: () => Promise<string | null>;
    call: (s: SigningSession, c: ConfidentialContracts) => Promise<InvokeResult>;
  }): Promise<void> {
    return this.#h.run(
      {
        title: p.title,
        layer: "confidential",
        initiator: "issuer",
        steps: [
          { key: "request", lane: "initiator", label: "Request", title: p.title, detail: p.detail },
          ...signedSteps("issuer", p.confirmed),
        ],
      },
      async (op) => {
        const c = this.#need();
        const why = await p.already();
        if (why) {
          op.skip("approval");
          op.skip("signed");
          op.skip("confirmed", why);
          return;
        }
        const sent = await onChain(op, "confirmed", () =>
          op.signFor("issuer", SIGNED)({ summary: p.title, items: p.items }, (s) => p.call(s, c)),
        );
        op.confirmed("confirmed", sent);
      },
    );
  }

  /**
   * Seize `stroops` from `name`'s balance in the token, settled to the Issuer,
   * which burns it as a classic clawback does. `name` must be frozen in the
   * token, so its balance cannot move before the proof lands. The Issuer asks
   * blind: Compliance checks the amount against the balance only it can read,
   * waits for Approve, and builds the proof; then the Issuer's custody
   * approval and signature. The amount is public; what is left stays hidden.
   */
  clawback(name: HolderName, stroops: bigint): Promise<void> {
    if (stroops <= 0n) return Promise.reject(new Error("amount must be positive"));
    const label = ACCOUNTS[name].label;
    const amt = `${units(stroops)} ${this.#h.record().assetCode}`;
    return this.#h.run(
      {
        title: `Claw back ${amt} from ${label} in the token`,
        layer: "confidential",
        initiator: "issuer",
        steps: [
          {
            key: "request",
            lane: "initiator",
            label: "Request",
            title: `Claw back ${amt} from ${label}`,
            detail: "from its balance in the token, to the Issuer, which burns it",
          },
          {
            key: "decision",
            lane: "compliance",
            label: "Compliance",
            title: `Compliance checks ${label}'s balance`,
            approveLabel: "Approve and build proof",
          },
          {
            key: "proof",
            lane: "compliance",
            label: "Proof",
            title: "Clawback proof built",
            detail: "clawback circuit · from the openings Compliance keeps, with its audit key",
          },
          ...signedSteps("issuer", `Confirmed · ${amt} from ${label} to the Issuer, burned`).map((s) =>
            s.key === "confirmed" ? { ...s, detail: "a clawback's amount is public; the balance left stays hidden" } : s,
          ),
          { key: "after", lane: "compliance", label: "Recorded", title: `${label}'s total, as Compliance sees it` },
        ],
      },
      async (op) => {
        const c = this.#need();
        const st = await this.status(name);
        if (!st.registered) throw new Error(`${label} is not registered in the token`);
        if (!st.frozen) {
          throw new Error(`freeze ${label} in the token first: its balance must not move before the proof lands`);
        }
        const account = this.#addr(name);
        const issuer = this.#addr("issuer");
        const comp = this.compliance();

        op.at("decision", { detail: "syncing the balances it decrypts" });
        const d = await comp.decideClawback({ account, amount: stroops, destination: issuer });
        op.update("decision", decisionText(d, (a) => this.#label(a)));
        if (!d.ok) throw new ComplianceRefusedError(d);
        await op.decision("decision");

        op.at("proof");
        const t0 = Date.now();
        const { proof } = await comp.clawbackProof({ account, amount: stroops, destination: issuer });
        op.done("proof", { detail: `clawback circuit · ${seconds(t0)} · from the openings Compliance keeps` });

        const sent = await onChain(op, "confirmed", () =>
          op.signFor("issuer", SIGNED)(
            { summary: `Claw back ${amt} from ${label}`, items: [`clawback · ${amt} from ${label} → Issuer`] },
            (s) => submitClawback(this.client(), s.signer, c.token, account, stroops, issuer, proof, s.address),
          ),
        );
        op.confirmed("confirmed", sent);
        await this.#recordAfter(op, name);
      },
    );
  }

  // -- registration ------------------------------------------------------------------

  /**
   * Give `name` its account in the token, bound to Compliance's audit key.
   * The Issuer asks for Treasury's, Treasury for the clients'; either way the
   * proof is built with the holder's `sk` and the holder's key signs.
   */
  register(name: HolderName): Promise<void> {
    const label = ACCOUNTS[name].label;
    const code = this.#h.record().assetCode;
    return this.#h.run(
      {
        title: `Register ${label} in the token`,
        layer: "confidential",
        initiator: name === "treasury" ? "issuer" : "treasury",
        steps: [
          {
            key: "request",
            lane: "initiator",
            label: "Request",
            title: `Register ${label}`,
            detail: `its account in the token, bound to Compliance's audit key (auditor ${AUDITOR_ID})`,
          },
          {
            key: "proof",
            lane: "initiator",
            label: "Proof",
            title: `Proof of ${label}'s key built`,
            detail: `register circuit · ${label}'s sk from custody`,
          },
          ...signedSteps(name, `register · ${label} under auditor ${AUDITOR_ID}`),
        ],
      },
      async (op) => {
        const st = await this.status(name);
        if (st.registered) {
          op.skip("proof");
          op.skip("approval");
          op.skip("signed");
          op.skip("confirmed", "already registered");
          return;
        }
        if (!st.allowed) throw new Error(`the Issuer allows ${label} on the allowlist first`);
        const asset = this.#h.asset.asset;
        const tl = asset ? await this.#h.classic.trustline(this.#addr(name), asset) : null;
        if (!tl?.authorized) {
          throw new Error(`${label}'s ${code} trustline must be authorized: the token checks the SAC (passthrough)`);
        }
        const h = this.holder(name);
        op.at("proof");
        const t0 = Date.now();
        const prepared = await h.proveRegister();
        op.done("proof", { detail: `register circuit · ${seconds(t0)} · ${label}'s sk from custody` });
        const sent = await onChain(op, "confirmed", () => h.sendRegister(prepared, { sign: op.signFor(name, SIGNED) }));
        op.confirmed("confirmed", sent);
      },
    );
  }

  // -- holders -----------------------------------------------------------------------

  /**
   * Compliance's authorization for this operation, drawn on its "compliance"
   * step: active when the token asks, titled with the decision, waiting for
   * Approve unless the rule passes it on its own (a self-deposit) or
   * auto-approve is on.
   */
  #approver(op: Op): AuthSigner {
    return this.compliance().approver({
      sign: op.signFor("compliance", { approval: "compliance", signed: "signed" }),
      onAsked: () => op.at("compliance", { detail: "decoding the authorization the token asks for" }),
      onDecision: (d) => op.update("compliance", decisionText(d, (a) => this.#label(a))),
    });
  }

  /** Move `stroops` of `name`'s trustline into its own receiving balance. The amount is public. */
  deposit(name: HolderName, stroops: bigint): Promise<void> {
    if (stroops <= 0n) return Promise.reject(new Error("amount must be positive"));
    const label = ACCOUNTS[name].label;
    const amt = `${units(stroops)} ${this.#h.record().assetCode}`;
    return this.#h.run(
      {
        title: `${label} deposits ${amt} into the token`,
        layer: "confidential",
        crossing: "in",
        initiator: name,
        steps: [
          {
            key: "request",
            lane: "initiator",
            label: "Request",
            title: `Deposit ${amt} into the token`,
            detail: `from ${label}'s trustline into its own receiving balance`,
            layer: "classic",
          },
          { key: "approval", lane: "custody", label: `${label} · Custody approval`, title: `Signature request · ${label}` },
          { key: "compliance", lane: "compliance", label: "Compliance", title: "Compliance checks the deposit" },
          { key: "signed", lane: "custody", label: "Signed" },
          {
            key: "confirmed",
            lane: "stellar",
            label: "Confirmed",
            title: `Confirmed · ${amt} into the token`,
            detail: "a deposit's amount is public",
          },
        ],
      },
      async (op) => {
        await this.#registered(name);
        const sent = await onChain(op, "confirmed", () =>
          this.holder(name).deposit(stroops, this.#approver(op), { sign: op.signFor(name, SIGNED) }),
        );
        op.confirmed("confirmed", sent);
      },
    );
  }

  /** Fold `name`'s receiving balance into its spendable one. */
  merge(name: HolderName): Promise<void> {
    const label = ACCOUNTS[name].label;
    return this.#h.run(
      {
        title: `${label} merges received funds`,
        layer: "confidential",
        initiator: name,
        steps: [
          {
            key: "request",
            lane: "initiator",
            label: "Request",
            title: "Merge received funds",
            detail: "the receiving balance folds into the spendable one; no proof, no amount shown",
          },
          ...signedSteps(name, "Confirmed · merge, amount hidden"),
        ],
      },
      async (op) => {
        await this.#registered(name);
        const sent = await onChain(op, "confirmed", () => this.holder(name).merge({ sign: op.signFor(name, SIGNED) }));
        op.confirmed("confirmed", sent);
      },
    );
  }

  /**
   * `from` pays the registered `to` with the amount hidden: proof, then
   * `from`'s custody approval, then Compliance's (decrypt, cap rule,
   * Approve), then the signature. Afterwards Compliance's view of `to`.
   */
  transfer(from: HolderName, to: HolderName, stroops: bigint): Promise<void> {
    if (from === to) return Promise.reject(new Error("transfer to another account"));
    if (stroops <= 0n) return Promise.reject(new Error("amount must be positive"));
    const [f, t] = [ACCOUNTS[from].label, ACCOUNTS[to].label];
    const amt = `${units(stroops)} ${this.#h.record().assetCode}`;
    return this.#h.run(
      {
        title: `${f} → ${t} · transfer ${amt}`,
        layer: "confidential",
        initiator: from,
        steps: [
          {
            key: "request",
            lane: "initiator",
            label: "Request",
            title: `Transfer ${amt} to ${t}`,
            detail: "the ledger will show both parties, never the amount",
          },
          {
            key: "proof",
            lane: "initiator",
            label: "Proof",
            title: "State checked, proof built",
            detail: `transfer circuit · ${f}'s sk from custody`,
          },
          { key: "approval", lane: "custody", label: `${f} · Custody approval`, title: `Signature request · ${f}` },
          {
            key: "compliance",
            lane: "compliance",
            label: "Compliance",
            title: "Compliance decrypts the amount and checks the cap",
          },
          { key: "signed", lane: "custody", label: "Signed" },
          {
            key: "confirmed",
            lane: "stellar",
            label: "Confirmed",
            title: "Confirmed · amount hidden",
            detail: `the event shows ${f} → ${t} and ciphertexts only ${t} and Compliance open`,
          },
          { key: "after", lane: "compliance", label: "Recorded", title: `${t}'s total, as Compliance sees it` },
        ],
      },
      async (op) => {
        await this.#registered(from);
        const toAddr = this.#addr(to);
        const h = this.holder(from);
        op.at("proof");
        const t0 = Date.now();
        const prepared = await h.proveTransfer(toAddr, stroops, { toLabel: t });
        op.done("proof", { detail: `transfer circuit · ${seconds(t0)} · ${f}'s sk from custody` });
        const manual = !this.#h.custody.view().autoApprove;
        const sent = await onChain(op, "confirmed", () =>
          h.sendTransfer(prepared, this.#approver(op), {
            sign: op.signFor(from, SIGNED),
            toLabel: t,
            authValidLedgers: manual ? MANUAL_AUTH_LEDGERS : undefined,
          }),
        );
        op.confirmed("confirmed", sent);
        await this.#recordAfter(op, to);
      },
    );
  }

  /** The "after" step: `to`'s total across both layers as Compliance now sees it (and its view, refreshed). */
  async #recordAfter(op: Op, to: HolderName): Promise<void> {
    op.at("after");
    const t = ACCOUNTS[to].label;
    try {
      const comp = this.compliance();
      await comp.sync();
      const h = await comp.holding(this.#addr(to));
      if (h.spendable === null || h.receiving === null) {
        op.skip("after", `Compliance cannot open ${t}'s balance`);
        return;
      }
      const total = h.classic + h.spendable + h.receiving;
      op.done("after", {
        title: h.cap === null ? `${t} now holds ${units(total)}` : `${t} now ${units(total)} of ${units(h.cap)}`,
        detail: `classic ${units(h.classic)} + spendable ${units(h.spendable)} + received ${units(h.receiving)}`,
      });
      this.#audited = { ...this.#audited, [to]: { spendable: h.spendable, receiving: h.receiving } };
      this.#changed();
    } catch (e) {
      op.skip("after", `not read: ${errMsg(e)}`);
    }
  }

  /** Move `stroops` of `name`'s spendable balance back to its own trustline. The amount is public. */
  withdraw(name: HolderName, stroops: bigint): Promise<void> {
    if (stroops <= 0n) return Promise.reject(new Error("amount must be positive"));
    const label = ACCOUNTS[name].label;
    const code = this.#h.record().assetCode;
    const amt = `${units(stroops)} ${code}`;
    const [approval, signed, confirmed] = signedSteps(name, `Confirmed · ${amt} back on ${label}'s trustline`);
    return this.#h.run(
      {
        title: `${label} withdraws ${amt} from the token`,
        layer: "confidential",
        crossing: "out",
        initiator: name,
        steps: [
          {
            key: "request",
            lane: "initiator",
            label: "Request",
            title: `Withdraw ${amt} to the trustline`,
            detail: `from ${label}'s spendable balance back to its ${code} trustline`,
          },
          {
            key: "proof",
            lane: "initiator",
            label: "Proof",
            title: "State checked, proof built",
            detail: `withdraw circuit · ${label}'s sk from custody`,
          },
          approval,
          signed,
          { ...confirmed, detail: "a withdrawal's amount is public", layer: "classic" },
        ],
      },
      async (op) => {
        await this.#registered(name);
        const h = this.holder(name);
        op.at("proof");
        const t0 = Date.now();
        const prepared = await h.proveWithdraw(stroops);
        op.done("proof", { detail: `withdraw circuit · ${seconds(t0)} · ${label}'s sk from custody` });
        const sent = await onChain(op, "confirmed", () => h.sendWithdraw(prepared, { sign: op.signFor(name, SIGNED) }));
        op.confirmed("confirmed", sent);
      },
    );
  }

  async #registered(name: HolderName): Promise<void> {
    this.#need();
    if (!(await this.client().confidentialBalance(this.#addr(name)))) {
      throw new Error(`${ACCOUNTS[name].label} is not registered in the token`);
    }
  }
}

/** Compliance's step, titled with its decision: the arithmetic for the cap and balance rules. */
function decisionText(d: ApprovalDecision, name: (a: string) => string): Partial<StepSpec> {
  if (d.rule === "self-deposit") {
    return { title: `Self-deposit of ${units(d.amount!)} by ${name(d.to)}: total unchanged`, detail: undefined };
  }
  if (d.operation === "clawback") {
    // The refusal's reason, with the arithmetic, is the step's error.
    if (!d.ok) return { title: `Clawback of ${units(d.amount!)} refused`, detail: undefined };
    return { title: d.reason, detail: "spendable + received, which the clawback merges and takes the amount from" };
  }
  const amount = d.amount === null ? "" : `Decrypted ${units(d.amount)} · `;
  // The refusal's reason, with the arithmetic, is the step's error.
  if (!d.ok) return { title: `${amount}refused`, detail: undefined };
  return {
    title: `${amount}${d.reason}`,
    detail:
      d.rule === "cap" ? `${name(d.to)}: classic + spendable + received + this transfer, against its cap` : undefined,
  };
}
