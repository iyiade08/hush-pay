/**
 * The custody mock: one record per named account of the space, holding its
 * keys, and the only code that reads an account secret.
 *
 * Shaped like an institutional custodian's request → approve → sign: a caller
 * asks for a signature on behalf of an account with a summary of what it is
 * for; for an account marked "requires approval" the request waits until
 * someone presses Approve or Reject; once approved the caller gets a signing
 * session for that one operation, which may sign several transactions or
 * authorization entries before it closes. Requests for the same account run
 * one at a time, so two approved operations never build on the same sequence
 * number.
 *
 * Unlike a custodian it also holds each holder's confidential root (from which
 * `sk` is derived per token) and Compliance's audit key, and hands those to the
 * active role on request: proofs and decryption happen in the page. The
 * account secret is never handed out.
 *
 * A mock, stated in the UI: every key is a plain value in browser storage,
 * testnet only.
 */

import {
  Keypair,
  TransactionBuilder,
  authorizeEntry,
  type FeeBumpTransaction,
  type Transaction,
  type xdr,
} from "@stellar/stellar-sdk";
import {
  auditorPublicKey,
  deriveSk,
  fromHex,
  randomScalar,
  toHex32,
  type AuthSigner,
  type Point,
  type Signer,
} from "stellar-confidential-token-sdk";
import { readJson, writeJson, type KV } from "./storage";

// ---------------------------------------------------------------------------
// Named accounts
// ---------------------------------------------------------------------------

export const ACCOUNT_NAMES = ["ops", "issuer", "treasury", "compliance", "clientA", "clientB"] as const;
export type AccountName = (typeof ACCOUNT_NAMES)[number];

export type KeyKind = "account" | "confidential" | "audit";

export interface AccountInfo {
  name: AccountName;
  label: string;
  /** Key types custody holds for it, beyond the account key every account has. */
  keys: readonly KeyKind[];
  /** Gated by default (decision 5 of the plan: Issuer like Treasury; Compliance too). */
  gatedByDefault: boolean;
  role: string;
}

export const ACCOUNTS: Record<AccountName, AccountInfo> = {
  ops: {
    name: "ops",
    label: "Ops",
    keys: ["account"],
    gatedByDefault: false,
    role: "Funded by friendbot; creates and tops up every other account.",
  },
  issuer: {
    name: "issuer",
    label: "Issuer",
    keys: ["account"],
    gatedByDefault: true,
    role: "Issues the asset, controls who may hold it, deploys and administers the confidential token.",
  },
  treasury: {
    name: "treasury",
    label: "Treasury",
    keys: ["account", "confidential"],
    gatedByDefault: true,
    role: "Receives minted supply and distributes it to clients, in either form.",
  },
  compliance: {
    name: "compliance",
    label: "Compliance",
    keys: ["account", "audit"],
    gatedByDefault: true,
    role: "Watches classic transfers; decrypts confidential ones and approves each.",
  },
  clientA: {
    name: "clientA",
    label: "Client A",
    keys: ["account", "confidential"],
    gatedByDefault: false,
    role: "Holder. Receives from Treasury and pays Client B in both forms.",
  },
  clientB: {
    name: "clientB",
    label: "Client B",
    keys: ["account", "confidential"],
    gatedByDefault: false,
    role: "Holder. Receives from Treasury and pays Client A in both forms.",
  },
};

/** The accounts that hold the asset: a trustline in the classic layer, an account in the token. */
export const HOLDERS = ["treasury", "clientA", "clientB"] as const;
export type HolderName = (typeof HOLDERS)[number];

/** The holders with a cap. Treasury has none. */
export const CLIENTS = ["clientA", "clientB"] as const;
export type ClientName = (typeof CLIENTS)[number];

export function isClient(name: AccountName): name is ClientName {
  return (CLIENTS as readonly string[]).includes(name);
}

export const KEY_LABELS: Record<KeyKind, string> = {
  account: "Account key",
  confidential: "Confidential key (sk)",
  audit: "Audit key",
};

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

/**
 * - `queued`: behind another request for the same account.
 * - `pending`: waiting for Approve or Reject.
 * - `approved`: the operation is running and may sign.
 * - `completed` / `failed`: the operation ended, after signing or not.
 * - `rejected`: refused; nothing was signed.
 * - `interrupted`: the page went away while it was open.
 */
export type RequestStatus = "queued" | "pending" | "approved" | "completed" | "failed" | "rejected" | "interrupted";

/**
 * How a request got past the approval step. `by-rule`: the requester applied
 * a rule that needs no person (Compliance signing a self-deposit), so custody
 * did not wait even for a gated account.
 */
export type ApprovalMode = "manual" | "auto" | "not-required" | "by-rule";

export interface SignatureRequest {
  id: string;
  account: AccountName;
  address: string;
  summary: string;
  /** What the operation will sign, one line each; approved once for all of them. */
  items: string[];
  status: RequestStatus;
  approval?: ApprovalMode;
  /** One entry per signature made: "transaction" or "authorization". */
  signatures: ("transaction" | "authorization")[];
  createdAt: string;
  decidedAt?: string;
  completedAt?: string;
  error?: string;
}

export class RequestRejectedError extends Error {
  constructor(
    readonly request: SignatureRequest,
    reason?: string,
  ) {
    super(`${ACCOUNTS[request.account].label} did not approve "${request.summary}"${reason ? `: ${reason}` : ""}`);
    this.name = "RequestRejectedError";
  }
}

/**
 * What an approved request may do until it closes. Every signature is logged
 * against the request.
 */
export interface SigningSession {
  readonly requestId: string;
  readonly account: AccountName;
  readonly address: string;
  /** Sign a transaction in place and return it. */
  signTransaction<T extends Transaction | FeeBumpTransaction>(tx: T): T;
  /** The SDK's {@link Signer}: base64 XDR in, signed base64 XDR out. */
  readonly signer: Signer;
  /** Sign an authorization entry for this account (a second party's `require_auth`). */
  signAuthEntry(
    entry: xdr.SorobanAuthorizationEntry,
    validUntilLedger: number,
    networkPassphrase: string,
  ): Promise<xdr.SorobanAuthorizationEntry>;
  /** The SDK's {@link AuthSigner} over {@link signAuthEntry}. */
  readonly authSigner: AuthSigner;
}

export interface RequestSpec {
  summary: string;
  items?: string[];
  /** Called with the request's id as soon as it is logged, before approval. */
  onCreated?: (id: string) => void;
  /** Called when the request starts waiting for Approve or Reject (a gated account, auto-approve off). */
  onPending?: () => void;
  /**
   * The rule that approved it, in one line: custody signs without waiting,
   * whatever the account's gate. For Compliance's self-deposit approvals,
   * which plan decision 1 has signed by rule with no button.
   */
  byRule?: string;
  /** Pass a gated account's request at once, as auto-approve does: the space's automatic setup. */
  autoApprove?: boolean;
}

/** {@link Custody.withSignature} bound to one account (`custody.signFor(name)`). */
export type SignFor = <T>(spec: RequestSpec, fn: (s: SigningSession) => Promise<T>) => Promise<T>;

// ---------------------------------------------------------------------------
// Keys handed to the active role
// ---------------------------------------------------------------------------

export interface RoleKeys {
  name: AccountName;
  address: string;
  /**
   * The holder's `sk` for one token, derived from its root as
   * `deriveSk(root, token, account)`; null for a non-holder or before a token
   * is named.
   */
  confidential: { sk: bigint; vk: bigint; addrF: bigint; acctF: bigint } | null;
  /** Compliance's audit key pair; null for everyone else. */
  audit: { secret: bigint; publicKey: Point } | null;
}

// ---------------------------------------------------------------------------
// Persisted state and the public view
// ---------------------------------------------------------------------------

interface StoredRecord {
  name: AccountName;
  address: string;
  secret: string;
  /** Holders: 32 random bytes, hex. `sk` is derived from it per token. */
  confidentialRoot?: string;
  /** Compliance: the audit secret `k`, hex (`K_aud = k·H`). */
  auditSecret?: string;
  createdAt: string;
}

interface Stored {
  v: 1;
  records: Partial<Record<AccountName, StoredRecord>>;
  /** Which accounts need Approve before custody signs. */
  gated: Record<AccountName, boolean>;
  autoApprove: boolean;
  requests: SignatureRequest[];
}

export interface AccountView {
  name: AccountName;
  label: string;
  /** Null until custody has created the account's keys. */
  address: string | null;
  keys: readonly KeyKind[];
  requiresApproval: boolean;
  /** Compliance only: `K_aud` x-coordinate, hex, for display. */
  auditPublicX?: string;
  createdAt?: string;
}

export interface CustodyView {
  accounts: Record<AccountName, AccountView>;
  /** Newest first. */
  requests: SignatureRequest[];
  autoApprove: boolean;
  /** Requests waiting for Approve. */
  pending: SignatureRequest[];
}

const MAX_REQUESTS = 200;
const OPEN: RequestStatus[] = ["queued", "pending", "approved"];

function now(): string {
  return new Date().toISOString();
}

function randomHex(bytes: number): string {
  const b = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(h: string): Uint8Array {
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(2 * i, 2 * i + 2), 16);
  return out;
}

function emptyStored(): Stored {
  const gated = Object.fromEntries(ACCOUNT_NAMES.map((n) => [n, ACCOUNTS[n].gatedByDefault])) as Record<
    AccountName,
    boolean
  >;
  return { v: 1, records: {}, gated, autoApprove: false, requests: [] };
}

// ---------------------------------------------------------------------------
// Custody
// ---------------------------------------------------------------------------

export class Custody {
  readonly #kv: KV;
  readonly #key: string;
  readonly #passphrase: string;
  #s: Stored;
  #view: CustodyView;
  /** Set by {@link close}: nothing is written after the space is gone. */
  #closed = false;
  readonly #listeners = new Set<() => void>();
  /** Per-account tail of the request queue. */
  readonly #tails = new Map<AccountName, Promise<void>>();
  /** Approve/Reject callbacks of requests in `pending`. */
  readonly #decisions = new Map<string, (ok: boolean, reason?: string) => void>();

  /**
   * @param kv          where custody persists
   * @param key         its storage key (inside the space's namespace)
   * @param networkPassphrase  the network every signature is for
   */
  constructor(kv: KV, key: string, networkPassphrase: string) {
    this.#kv = kv;
    this.#key = key;
    this.#passphrase = networkPassphrase;
    const loaded = readJson<Stored>(kv, key);
    this.#s = loaded?.v === 1 ? { ...emptyStored(), ...loaded } : emptyStored();
    // Whatever was open when the page last went away can no longer finish.
    let changed = false;
    for (const r of this.#s.requests) {
      if (OPEN.includes(r.status)) {
        r.status = "interrupted";
        r.completedAt ??= now();
        changed = true;
      }
    }
    this.#view = this.#buildView();
    if (changed) this.#persist();
  }

  // -- observation -----------------------------------------------------------

  subscribe = (fn: () => void): (() => void) => {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  };

  /** Immutable view, replaced on every change (for `useSyncExternalStore`). */
  view = (): CustodyView => this.#view;

  #buildView(): CustodyView {
    const accounts = Object.fromEntries(
      ACCOUNT_NAMES.map((name) => {
        const rec = this.#s.records[name];
        const info = ACCOUNTS[name];
        const v: AccountView = {
          name,
          label: info.label,
          address: rec?.address ?? null,
          keys: info.keys,
          requiresApproval: this.#s.gated[name],
          createdAt: rec?.createdAt,
        };
        if (rec?.auditSecret) v.auditPublicX = toHex32(auditorPublicKey(fromHex(rec.auditSecret)).toAffine().x);
        return [name, v];
      }),
    ) as Record<AccountName, AccountView>;
    const requests = [...this.#s.requests].reverse().map((r) => ({ ...r, signatures: [...r.signatures] }));
    return {
      accounts,
      requests,
      autoApprove: this.#s.autoApprove,
      pending: requests.filter((r) => r.status === "pending"),
    };
  }

  #persist(): void {
    if (this.#s.requests.length > MAX_REQUESTS) {
      this.#s.requests = this.#s.requests.slice(-MAX_REQUESTS);
    }
    if (!this.#closed) writeJson(this.#kv, this.#key, this.#s);
    this.#view = this.#buildView();
    for (const fn of this.#listeners) fn();
  }

  // -- accounts and keys -------------------------------------------------------

  has(name: AccountName): boolean {
    return !!this.#s.records[name];
  }

  address(name: AccountName): string | null {
    return this.#s.records[name]?.address ?? null;
  }

  /** Generate the account's keys. Throws if custody already holds them. */
  createAccount(name: AccountName): string {
    if (this.#s.records[name]) throw new Error(`custody already holds keys for ${ACCOUNTS[name].label}`);
    const kp = Keypair.random();
    const rec: StoredRecord = { name, address: kp.publicKey(), secret: kp.secret(), createdAt: now() };
    if (ACCOUNTS[name].keys.includes("confidential")) rec.confidentialRoot = randomHex(32);
    if (ACCOUNTS[name].keys.includes("audit")) rec.auditSecret = toHex32(randomScalar());
    this.#s.records[name] = rec;
    this.#persist();
    return rec.address;
  }

  /**
   * The address plus the keys the active role works with: `sk` for a holder
   * (once a token is named), the audit key pair for Compliance. Never the
   * account secret.
   */
  keysFor(name: AccountName, token?: string): RoleKeys | null {
    const rec = this.#s.records[name];
    if (!rec) return null;
    let confidential: RoleKeys["confidential"] = null;
    if (rec.confidentialRoot && token) {
      const d = deriveSk(hexToBytes(rec.confidentialRoot), token, rec.address);
      confidential = { sk: d.sk, vk: d.vk, addrF: d.addrF, acctF: d.acctF };
    }
    let audit: RoleKeys["audit"] = null;
    if (rec.auditSecret) {
      const secret = fromHex(rec.auditSecret);
      audit = { secret, publicKey: auditorPublicKey(secret) };
    }
    return { name, address: rec.address, confidential, audit };
  }

  /** Compliance's `K_aud = k·H`, for registering it on-chain; null for any other account. */
  auditPublicKey(name: AccountName): Point | null {
    const s = this.#s.records[name]?.auditSecret;
    return s ? auditorPublicKey(fromHex(s)) : null;
  }

  // -- approval policy ---------------------------------------------------------

  setRequiresApproval(name: AccountName, on: boolean): void {
    this.#s.gated[name] = on;
    this.#persist();
  }

  /** Approve gated requests as they arrive. Also releases any waiting now. */
  setAutoApprove(on: boolean): void {
    this.#s.autoApprove = on;
    this.#persist();
    if (on) for (const r of this.#s.requests.filter((r) => r.status === "pending")) this.#decide(r.id, true, "auto");
  }

  approve(id: string): void {
    this.#decide(id, true, "manual");
  }

  reject(id: string, reason?: string): void {
    this.#decide(id, false, "manual", reason);
  }

  #decide(id: string, ok: boolean, mode: ApprovalMode, reason?: string): void {
    const r = this.#find(id);
    const cb = this.#decisions.get(id);
    if (!r || r.status !== "pending" || !cb) return;
    this.#decisions.delete(id);
    r.decidedAt = now();
    r.approval = mode;
    cb(ok, reason);
  }

  /** A copy of request `id`, if it is still in the log. */
  request(id: string): SignatureRequest | undefined {
    const r = this.#find(id);
    return r ? { ...r, signatures: [...r.signatures], items: [...r.items] } : undefined;
  }

  #find(id: string): SignatureRequest | undefined {
    return this.#s.requests.find((r) => r.id === id);
  }

  #update(id: string, patch: Partial<SignatureRequest>): void {
    const r = this.#find(id);
    if (!r) return;
    Object.assign(r, patch);
    this.#persist();
  }

  // -- signing -----------------------------------------------------------------

  /**
   * Run one operation for `account`: log the request, wait for its turn on the
   * account, wait for approval if the account is gated, then call `fn` with a
   * signing session that closes when `fn` settles.
   *
   * @throws {@link RequestRejectedError} if refused; nothing is signed.
   */
  async withSignature<T>(account: AccountName, spec: RequestSpec, fn: (s: SigningSession) => Promise<T>): Promise<T> {
    const rec = this.#s.records[account];
    if (!rec) throw new Error(`custody holds no keys for ${ACCOUNTS[account].label}`);
    const req: SignatureRequest = {
      id: randomHex(6),
      account,
      address: rec.address,
      summary: spec.summary,
      items: spec.items ?? [],
      status: "queued",
      signatures: [],
      createdAt: now(),
    };
    this.#s.requests.push(req);
    this.#persist();
    spec.onCreated?.(req.id);

    const release = await this.#acquire(account);
    try {
      const gated = this.#s.gated[account];
      if (gated && !this.#s.autoApprove && !spec.autoApprove && !spec.byRule) {
        const decision = new Promise<{ ok: boolean; reason?: string }>((resolve) =>
          this.#decisions.set(req.id, (ok, reason) => resolve({ ok, reason })),
        );
        this.#update(req.id, { status: "pending" });
        spec.onPending?.();
        const { ok, reason } = await decision;
        if (!ok) {
          this.#update(req.id, { status: "rejected", completedAt: now(), error: reason });
          throw new RequestRejectedError(this.#find(req.id) ?? req, reason);
        }
        this.#update(req.id, { status: "approved" });
      } else {
        this.#update(req.id, {
          status: "approved",
          approval: spec.byRule ? "by-rule" : gated ? "auto" : "not-required",
          decidedAt: now(),
        });
      }

      let open = true;
      const session = this.#session(req.id, account, rec, () => open);
      try {
        const out = await fn(session);
        this.#update(req.id, { status: "completed", completedAt: now() });
        return out;
      } catch (e) {
        this.#update(req.id, { status: "failed", completedAt: now(), error: e instanceof Error ? e.message : String(e) });
        throw e;
      } finally {
        open = false;
      }
    } finally {
      release();
    }
  }

  /** {@link withSignature} for `account`, to hand to code that signs as one account. */
  signFor(account: AccountName): SignFor {
    return (spec, fn) => this.withSignature(account, spec, fn);
  }

  /** Wait for the account's previous request to finish; returns the release. */
  async #acquire(account: AccountName): Promise<() => void> {
    const prev = this.#tails.get(account) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((r) => (release = r));
    const tail = prev.then(() => mine);
    this.#tails.set(account, tail);
    await prev;
    return () => {
      release();
      if (this.#tails.get(account) === tail) this.#tails.delete(account);
    };
  }

  #session(id: string, account: AccountName, rec: StoredRecord, isOpen: () => boolean): SigningSession {
    const kp = Keypair.fromSecret(rec.secret);
    const passphrase = this.#passphrase;
    const guard = () => {
      if (!isOpen()) throw new Error(`custody request ${id} is closed`);
    };
    const log = (kind: "transaction" | "authorization") => {
      const r = this.#find(id);
      if (r) this.#update(id, { signatures: [...r.signatures, kind] });
    };
    const signTransaction = <T extends Transaction | FeeBumpTransaction>(tx: T): T => {
      guard();
      tx.sign(kp);
      log("transaction");
      return tx;
    };
    const signAuthEntry = async (
      entry: xdr.SorobanAuthorizationEntry,
      validUntilLedger: number,
      networkPassphrase: string,
    ): Promise<xdr.SorobanAuthorizationEntry> => {
      guard();
      const signed = await authorizeEntry(entry, kp, validUntilLedger, networkPassphrase);
      log("authorization");
      return signed;
    };
    return {
      requestId: id,
      account,
      address: rec.address,
      signTransaction,
      signer: {
        publicKey: rec.address,
        sign: async (txXdr: string) => signTransaction(TransactionBuilder.fromXDR(txXdr, passphrase)).toXDR(),
      },
      signAuthEntry,
      authSigner: {
        address: rec.address,
        authorize: (entry, validUntilLedger, networkPassphrase) =>
          signAuthEntry(entry, validUntilLedger, networkPassphrase),
      },
    };
  }

  /**
   * Stop persisting and refuse every request still waiting, for a space being
   * reset. Requests already signing finish, but write nothing.
   */
  close(reason: string): void {
    this.#closed = true;
    for (const r of this.#s.requests.filter((r) => r.status === "pending")) this.#decide(r.id, false, "manual", reason);
  }
}
