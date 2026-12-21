/**
 * The space: one institution's setup in this browser. Its record (asset code,
 * contract ids once deployed, caps, setup progress, Ops' funding log) and its
 * custody live under one storage namespace, `ctd-inst:<id>:`. One space per
 * browser; `ctd-inst:current` names it.
 *
 * Ops is the space's first account: friendbot funds it once, and it creates
 * and tops up every other account. Creating a space generates every account's
 * keys, funds Ops and has Ops create the other five accounts in one
 * transaction. That is all a manual setup does. An automatic one goes on, one
 * operation per stage with every approval passed, until the token is ready
 * for Treasury: the Issuer sets the asset's flags, onboards Treasury and both
 * clients, deploys the SAC and the confidential token, and allows all three
 * in it; Treasury registers. Minting is left to the person. A setup that
 * stopped resumes from the first stage not on the ledger.
 *
 * One operation runs at a time across the space, each drawn by the tracker as
 * numbered steps (`operations.ts`). What the participants do with the asset in
 * the classic layer is `space.asset` (`asset.ts`), in the confidential token
 * `space.token` (`token.ts`).
 */

import { AssetLayer, type AssetState } from "./asset";
import { ACCOUNT_NAMES, ACCOUNTS, Custody, HOLDERS, type AccountName } from "./custody";
import { Classic, TESTNET, flagsSet, type Network } from "./classic";
import type { ConfidentialContracts } from "./deploy";
import type { ProverFor } from "./holder";
import { Operations, SIGNED, signedSteps, type Op, type OperationSpec } from "./operations";
import { ROOT, clearPrefix, readJson, spacePrefix, writeJson, type KV } from "./storage";
import { grouped as whole, short } from "./text";
import { TokenLayer, type TokenState } from "./token";

export { SpaceBusyError } from "./operations";

const CURRENT_KEY = `${ROOT}:current`;

/**
 * What Ops hands each account when creating it, in whole XLM. Provisional:
 * Phase 0 of the plan measures fees per operation; testnet rent makes some
 * contract calls cost several XLM. Ops starts with friendbot's 10,000.
 */
export const STARTING_XLM: Record<Exclude<AccountName, "ops">, bigint> = {
  issuer: 2000n,
  compliance: 50n,
  treasury: 1000n,
  clientA: 500n,
  clientB: 500n,
};

export const DEFAULT_TOP_UP_XLM = 500n;

export const DEFAULT_ASSET_CODE = "DEMO";

/** How far creating a space goes on its own: the accounts, or everything up to Treasury's registration. */
export type SetupMode = "auto" | "manual";

/** The automatic setup while it runs. */
export interface SetupProgress {
  /** Stages finished or found done, of {@link total}. */
  done: number;
  total: number;
  /** The stage running. */
  current: string;
}

/** One stage of the setup: whether the ledger already has it, and the operation that makes it so. */
interface Stage {
  label: string;
  done(): Promise<boolean>;
  run(): Promise<void>;
}

/** The accounts Ops creates when the space is set up: all but itself. */
const FUNDED = ACCOUNT_NAMES.filter((n): n is Exclude<AccountName, "ops"> => n !== "ops");

export interface FundingEntry {
  at: string;
  kind: "friendbot" | "create" | "top-up";
  /** Accounts funded and the XLM each got. */
  to: { name: AccountName; xlm: string }[];
  hash?: string;
  ledger?: number;
}

export interface SpaceRecord {
  v: 1;
  id: string;
  createdAt: string;
  network: Network["name"];
  assetCode: string;
  /** The SAC once deployed; the rest once the confidential token's deploy finished. */
  contracts: { sac?: string; token?: string; auditorRegistry?: string; allowlist?: string };
  /** The token's deploy ledger: where its event replays start. */
  deployLedger?: number;
  /** What an unfinished token deploy created, for the next run to resume from. */
  deploying?: Partial<ConfidentialContracts>;
  /** Per-client `max_balance` in stroops, set by the Issuer. */
  caps: Partial<Record<AccountName, string>>;
  /** The ledger of the Issuer's flags: where the asset's history, and Compliance's feed, start. */
  assetSince?: number;
  setup: {
    /** Friendbot funded Ops. */
    opsFunded: boolean;
    /**
     * Ops created every other account. Absent in a space set up when Ops
     * created only the Issuer and Compliance: its setup resumes.
     */
    accounts?: boolean;
    /** Absent in a space created before the choice existed: manual. */
    mode?: SetupMode;
    /** An automatic setup ran every stage. */
    autoDone?: boolean;
  };
  funding: FundingEntry[];
}

export interface SpaceView {
  record: SpaceRecord;
  /** The operation in flight, if any, and its current step. */
  busy: { label: string; step?: string } | null;
  /** XLM in stroops per created account; `null` = no account on the ledger. */
  balances: Partial<Record<AccountName, bigint | null>>;
  balancesAt?: string;
  setupComplete: boolean;
  /** Set while the automatic setup runs, between its operations too. */
  setupProgress: SetupProgress | null;
  /** The asset in the classic layer: flags, trustlines, the feed. */
  asset: AssetState;
  /** The asset in the confidential token: its contracts, holders, balances. */
  token: TokenState;
}

export interface SpaceOptions {
  net?: Network;
  /** Provers for the token's circuits; without them nothing that needs a proof runs. */
  provers?: ProverFor;
}

function now(): string {
  return new Date().toISOString();
}

function newId(): string {
  const b = new Uint8Array(4);
  globalThis.crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

export function validAssetCode(code: string): boolean {
  return /^[A-Za-z0-9]{1,12}$/.test(code);
}

export class Space {
  readonly custody: Custody;
  readonly classic: Classic;
  readonly operations: Operations;
  /** The asset in the classic layer: the Issuer's operations, payments, the feed. */
  readonly asset: AssetLayer;
  /** The asset in the confidential token: deploy, allowlist, registration, holders' operations. */
  readonly token: TokenLayer;
  readonly #kv: KV;
  #record: SpaceRecord;
  #balances: SpaceView["balances"] = {};
  #balancesAt?: string;
  #progress: SetupProgress | null = null;
  #setupRun: Promise<void> | null = null;
  #view: SpaceView;
  #closed = false;
  readonly #listeners = new Set<() => void>();

  private constructor(kv: KV, record: SpaceRecord, opts: SpaceOptions) {
    const net = opts.net ?? TESTNET;
    this.#kv = kv;
    this.#record = record;
    this.classic = new Classic(net);
    this.custody = new Custody(kv, `${spacePrefix(record.id)}custody`, net.passphrase);
    this.operations = new Operations(kv, `${spacePrefix(record.id)}operations`, this.custody);
    this.asset = new AssetLayer({
      custody: this.custody,
      classic: this.classic,
      kv,
      feedKey: `${spacePrefix(record.id)}feed`,
      record: () => this.#record,
      save: () => this.#changed(true),
      notify: () => this.#changed(false),
      run: (spec, fn) => this.#run(spec, fn),
    });
    this.token = new TokenLayer({
      custody: this.custody,
      classic: this.classic,
      kv,
      prefix: spacePrefix(record.id),
      asset: this.asset,
      record: () => this.#record,
      save: () => this.#changed(true),
      notify: () => this.#changed(false),
      run: (spec, fn) => this.#run(spec, fn),
      provers: () => opts.provers ?? null,
    });
    this.#view = this.#buildView();
    this.operations.subscribe(() => this.#changed(false));
  }

  /** The browser's space, if one was created. */
  static load(kv: KV, opts: SpaceOptions = {}): Space | null {
    const id = kv.getItem(CURRENT_KEY);
    if (!id) return null;
    const record = readJson<SpaceRecord>(kv, `${spacePrefix(id)}space`);
    if (!record || record.v !== 1) return null;
    return new Space(kv, record, opts);
  }

  /** A new, empty space. Run {@link setUp} next. */
  static create(kv: KV, init: { assetCode: string; mode: SetupMode }, opts: SpaceOptions = {}): Space {
    const net = opts.net ?? TESTNET;
    const { assetCode, mode } = init;
    if (!validAssetCode(assetCode)) throw new Error("asset code: 1 to 12 letters or digits");
    const record: SpaceRecord = {
      v: 1,
      id: newId(),
      createdAt: now(),
      network: net.name,
      assetCode,
      contracts: {},
      caps: {},
      setup: { opsFunded: false, accounts: false, mode },
      funding: [],
    };
    writeJson(kv, `${spacePrefix(record.id)}space`, record);
    kv.setItem(CURRENT_KEY, record.id);
    return new Space(kv, record, opts);
  }

  get id(): string {
    return this.#record.id;
  }

  /** Storage prefix for anything else the page keeps for this space. */
  get prefix(): string {
    return spacePrefix(this.#record.id);
  }

  get kv(): KV {
    return this.#kv;
  }

  // -- observation -------------------------------------------------------------

  subscribe = (fn: () => void): (() => void) => {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  };

  view = (): SpaceView => this.#view;

  #buildView(): SpaceView {
    const r = this.#record;
    const cur = this.operations.view().current;
    const step = cur?.steps.find((s) => s.status === "active" || s.status === "waiting");
    const p = this.#progress;
    return {
      record: structuredClone(r),
      // Busy between the automatic setup's operations too, so nothing starts in the gap.
      busy: cur ? { label: cur.title, step: step?.label } : p ? { label: "Automatic setup", step: p.current } : null,
      balances: { ...this.#balances },
      balancesAt: this.#balancesAt,
      setupComplete:
        r.setup.opsFunded && !!r.setup.accounts && (r.setup.mode !== "auto" || !!r.setup.autoDone),
      setupProgress: p ? { ...p } : null,
      asset: this.asset.state(),
      token: this.token.state(),
    };
  }

  #changed(persist: boolean): void {
    if (persist && !this.#closed) writeJson(this.#kv, `${this.prefix}space`, this.#record);
    this.#view = this.#buildView();
    for (const fn of this.#listeners) fn();
  }

  // -- the one-at-a-time runner -------------------------------------------------

  async #run<T>(spec: OperationSpec, fn: (op: Op) => Promise<T>): Promise<T> {
    try {
      return await this.operations.run(this.#progress ? { ...spec, autoApprove: true } : spec, fn);
    } finally {
      void this.refresh().catch(() => {});
    }
  }

  #logFunding(e: Omit<FundingEntry, "at">): void {
    this.#record.funding.push({ at: now(), ...e });
  }

  // -- reads ---------------------------------------------------------------------

  /**
   * Everything read from the ledger: XLM balances, the asset's flags and
   * trustlines, the feed, the token's holders and their balances.
   */
  async refresh(): Promise<void> {
    await Promise.all([this.refreshBalances(), this.asset.refresh(), this.asset.syncFeed(), this.token.refresh()]);
  }

  async refreshBalances(): Promise<void> {
    const named = (Object.keys(ACCOUNTS) as AccountName[])
      .map((n) => [n, this.custody.address(n)] as const)
      .filter((p): p is readonly [AccountName, string] => p[1] !== null);
    const got = await this.classic.xlmBalances(named.map(([, a]) => a));
    this.#balances = Object.fromEntries(named.map(([n, a]) => [n, got.get(a) ?? null]));
    this.#balancesAt = now();
    this.#changed(false);
  }

  // -- Ops ---------------------------------------------------------------------

  /**
   * Set the space up as its mode says, from the first stage not done: the
   * accounts; then, for an automatic setup, every stage up to Treasury's
   * registration, each its own operation with its approvals passed.
   */
  setUp(): Promise<void> {
    this.#setupRun ??= this.#setUp().finally(() => {
      this.#setupRun = null;
    });
    return this.#setupRun;
  }

  async #setUp(): Promise<void> {
    const r = this.#record;
    const accounts: Stage = {
      label: "Accounts",
      done: async () => r.setup.opsFunded && !!r.setup.accounts,
      run: () => this.#setUpAccounts(),
    };
    if (r.setup.mode !== "auto") {
      if (!(await accounts.done())) await accounts.run();
      return;
    }
    const stages = [accounts, ...this.#autoStages()];
    try {
      for (const [i, s] of stages.entries()) {
        this.#progress = { done: i, total: stages.length, current: s.label };
        this.#changed(false);
        if (!(await s.done())) await s.run();
      }
      r.setup.autoDone = true;
      this.#changed(true);
    } finally {
      this.#progress = null;
      this.#changed(false);
    }
  }

  /** What an automatic setup does after the accounts, in order. */
  #autoStages(): Stage[] {
    const code = this.#record.assetCode;
    const addr = (n: AccountName) => this.custody.address(n)!;
    const authorized = async (n: AccountName) => {
      const asset = this.asset.asset;
      return !!asset && !!(await this.classic.trustline(addr(n), asset))?.authorized;
    };
    return [
      {
        label: `${code} flags`,
        done: async () => flagsSet(await this.classic.issuerFlags(addr("issuer"))),
        run: () => this.asset.setFlags(),
      },
      ...HOLDERS.map((n) => ({
        label: `Onboard ${ACCOUNTS[n].label}`,
        done: () => authorized(n),
        run: () => this.asset.onboard(n),
      })),
      { label: `${code} SAC`, done: async () => !!this.#record.contracts.sac, run: () => this.asset.deploySac() },
      { label: "Confidential token", done: async () => !!this.token.contracts, run: () => this.token.deploy() },
      ...HOLDERS.map((n) => ({
        label: `Allow ${ACCOUNTS[n].label} in the token`,
        done: async () => (await this.token.status(n)).allowed,
        run: () => this.token.allow(n),
      })),
      {
        label: "Register Treasury in the token",
        done: async () => (await this.token.status("treasury")).registered,
        run: () => this.token.register("treasury"),
      },
    ];
  }

  /**
   * Create the space's accounts: Ops' key and friendbot funding, then every
   * other account's keys, and Ops creates those accounts on the ledger with
   * their starting XLM in one transaction. Resumes from the first step not
   * yet recorded.
   */
  #setUpAccounts(): Promise<void> {
    return this.#run(
      {
        title: "Set up the space",
        layer: "classic",
        initiator: "ops",
        steps: [
          { key: "request", lane: "initiator", label: "Request", title: "Set up the space", detail: `${this.#record.assetCode} on testnet` },
          { key: "opsKey", lane: "custody", label: "Ops key", title: "Custody generates Ops' key" },
          { key: "friendbot", lane: "stellar", label: "Friendbot", title: "Friendbot funds Ops · 10,000 XLM" },
          { key: "keys", lane: "custody", label: "Keys", title: "Custody generates every other account's keys" },
          ...signedSteps(
            "ops",
            `CreateAccount · ${FUNDED.map((n) => `${ACCOUNTS[n].label} ${whole(STARTING_XLM[n])} XLM`).join(", ")}`,
          ),
        ],
      },
      async (op) => {
        const c = this.custody;
        const r = this.#record;

        if (!c.has("ops")) {
          op.at("opsKey");
          op.done("opsKey", { detail: short(c.createAccount("ops")) });
        } else {
          op.skip("opsKey", "already held");
        }
        const ops = c.address("ops")!;

        if (!r.setup.opsFunded) {
          op.at("friendbot");
          const funded = await this.classic.exists(ops);
          const { hash } = funded ? { hash: undefined } : await this.classic.friendbot(ops);
          if (!funded) this.#logFunding({ kind: "friendbot", to: [{ name: "ops", xlm: "10000" }], hash });
          r.setup.opsFunded = true;
          this.#changed(true);
          op.confirmed("friendbot", { hash }, funded ? { detail: "already on the ledger" } : {});
        } else {
          op.skip("friendbot", "done before");
        }

        if (!r.setup.accounts) {
          const make = FUNDED.filter((n) => !c.has(n));
          if (make.length > 0) {
            op.at("keys");
            op.done("keys", {
              detail: make.map((n) => `${ACCOUNTS[n].label} ${short(c.createAccount(n))}`).join(" · "),
            });
          } else {
            op.skip("keys", "already held");
          }
          await this.#createOnLedger(op, FUNDED, "Create the space's accounts");
          r.setup.accounts = true;
          this.#changed(true);
        }
      },
    );
  }

  /** Ops creates on the ledger whichever of `names` is not there yet, in one transaction. */
  async #createOnLedger(op: Op, names: readonly Exclude<AccountName, "ops">[], summary: string): Promise<void> {
    const addrs = names.map((n) => this.custody.address(n)!);
    const have = await this.classic.xlmBalances(addrs);
    const missing = names.filter((_, i) => have.get(addrs[i]) === null);
    if (missing.length === 0) {
      for (const k of ["approval", "signed"]) op.skip(k);
      op.skip("confirmed", "already on the ledger");
      return;
    }
    const items = missing.map((n) => `CreateAccount ${ACCOUNTS[n].label} · ${whole(STARTING_XLM[n])} XLM`);
    if (missing.length < names.length) op.update("confirmed", { title: items.join(", ") });
    const sent = await op.signFor("ops", SIGNED)({ summary, items }, (s) =>
      this.classic.submit(
        s,
        missing.map((n) => Classic.createAccount(this.custody.address(n)!, STARTING_XLM[n])),
      ),
    );
    op.confirmed("confirmed", sent);
    this.#logFunding({
      kind: "create",
      to: missing.map((n) => ({ name: n, xlm: STARTING_XLM[n].toString() })),
      ...sent,
    });
    this.#changed(true);
  }

  /** Ops pays `xlm` to `name`. */
  topUp(name: Exclude<AccountName, "ops">, xlm: bigint): Promise<void> {
    if (xlm <= 0n) return Promise.reject(new Error("amount must be positive"));
    const label = ACCOUNTS[name].label;
    return this.#run(
      {
        title: `Top up ${label}`,
        layer: "classic",
        initiator: "ops",
        steps: [
          { key: "request", lane: "initiator", label: "Request", title: `Top up ${label} · ${whole(xlm)} XLM` },
          ...signedSteps("ops", `Payment · ${whole(xlm)} XLM to ${label}`),
        ],
      },
      async (op) => {
        const to = this.custody.address(name);
        if (!to) throw new Error(`${label} has no account yet`);
        const sent = await op.signFor("ops", SIGNED)(
          { summary: `Top up ${label}`, items: [`Payment ${whole(xlm)} XLM to ${label}`] },
          (s) => this.classic.submit(s, [Classic.payXlm(to, xlm)]),
        );
        op.confirmed("confirmed", sent);
        this.#logFunding({ kind: "top-up", to: [{ name, xlm: xlm.toString() }], ...sent });
        this.#changed(true);
      },
    );
  }

  // -- reset -----------------------------------------------------------------------

  /** Forget the space: its keys, request log and record. The accounts stay on testnet, unreachable. */
  reset(): void {
    this.#closed = true;
    this.operations.close("the space was reset");
    this.custody.close("the space was reset");
    clearPrefix(this.#kv, this.prefix);
    if (this.#kv.getItem(CURRENT_KEY) === this.id) this.#kv.removeItem(CURRENT_KEY);
  }
}
