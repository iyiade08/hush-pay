/**
 * The asset in the classic layer, as the space's participants use it. Each
 * action is one operation the tracker draws (`operations.ts`), signed through
 * custody:
 *
 *   Issuer      set the asset's flags; onboard Treasury or a client; mint to
 *               Treasury; freeze and unfreeze a trustline; claw back; deploy
 *               the SAC. It also sets each client's cap, kept in the space
 *               record for Compliance, with nothing on chain.
 *   holders     pay each other.
 *   Compliance  reads the feed: the SAC's events, which carry every classic
 *               operation on the asset too (CAP-67), whether or not the SAC
 *               is deployed.
 *
 * Ops creates every holder's account when the space is set up. Onboarding is
 * then one transaction with two signers, each approving in turn: the holder
 * opens its trustline, the Issuer authorizes it. A holder is never left half
 * onboarded.
 *
 * The ledger is the source of truth for flags, trustlines and balances
 * ({@link AssetLayer.refresh}). The space keeps the caps, the SAC's id once
 * deployed, and the feed, which outlives RPC's event retention (about seven
 * days) only through this storage.
 */

import { Asset, type xdr } from "@stellar/stellar-sdk";
import {
  ACCOUNTS,
  HOLDERS,
  isClient,
  type AccountName,
  type ClientName,
  type Custody,
  type HolderName,
  type SigningSession,
} from "./custody";
import { Classic, flagsSet, type IssuerFlags, type SacEvent, type Submitted, type Trustline } from "./classic";
import { SIGNED, signedSteps, type Op, type OperationSpec } from "./operations";
import { UNIT } from "./network";
import type { SpaceRecord } from "./space";
import { readJson, writeJson, type KV } from "./storage";
import { short, units } from "./text";

/** A client's cap when the Issuer onboards it and none is set: the primer's 1,000. */
export const DEFAULT_CAP = 1000n * UNIT;

/** Feed events kept in storage; older ones are dropped. */
export const MAX_FEED = 500;

/** What the asset layer needs from its space. */
export interface AssetHost {
  readonly custody: Custody;
  readonly classic: Classic;
  readonly kv: KV;
  /** Storage key of the feed. */
  readonly feedKey: string;
  /** The space record, live; call {@link save} after changing it. */
  record(): SpaceRecord;
  save(): void;
  /** The layer's state changed: rebuild the space's view. */
  notify(): void;
  /** The space's one-at-a-time runner. */
  run<T>(spec: OperationSpec, fn: (op: Op) => Promise<T>): Promise<T>;
}

export interface FeedState {
  /** Oldest first. */
  events: readonly SacEvent[];
  /** The first ledger the feed covers: the Issuer's flags. */
  from?: number;
  /** The last ledger read. */
  scannedTo?: number;
  /** Ledgers that left RPC's retention before this browser read them. */
  gap?: { from: number; to: number };
  syncedAt?: string;
  syncing: boolean;
  error?: string;
}

export interface AssetState {
  /** Null until read, or while the Issuer has no account. */
  flags: IssuerFlags | null;
  /** Per holder: absent until read, null with no trustline. */
  trustlines: Partial<Record<HolderName, Trustline | null>>;
  refreshedAt?: string;
  feed: FeedState;
}

interface StoredFeed {
  v: 1;
  from?: number;
  scannedTo?: number;
  gap?: { from: number; to: number };
  syncedAt?: string;
  events: (Omit<SacEvent, "amount"> & { amount?: string })[];
}

/** One signer's part of a transaction several accounts sign. */
interface Part {
  account: AccountName;
  /** Its approval step. */
  step: string;
  summary: string;
  /** What the operation is, for the request's list. */
  item: string;
  op: xdr.Operation;
}

/** Whether `name` may hold the asset: it has a trustline the Issuer authorized. */
export function authorized(st: AssetState, name: HolderName): boolean {
  return st.trustlines[name]?.authorized === true;
}

/** `name`'s cap in stroops, from the space record; null: none. */
export function capOf(record: SpaceRecord, name: AccountName): bigint | null {
  const c = record.caps[name];
  return c === undefined ? null : BigInt(c);
}

function now(): string {
  return new Date().toISOString();
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export class AssetLayer {
  readonly #h: AssetHost;
  #flags: IssuerFlags | null = null;
  #trustlines: AssetState["trustlines"] = {};
  #refreshedAt?: string;
  #feed: StoredFeed;
  /** The feed's events, replaced (never changed in place) on every sync. */
  #events: SacEvent[];
  #syncing: Promise<void> | null = null;
  #feedError?: string;
  #state: AssetState;

  constructor(host: AssetHost) {
    this.#h = host;
    const stored = readJson<StoredFeed>(host.kv, host.feedKey);
    this.#feed = stored?.v === 1 ? stored : { v: 1, events: [] };
    this.#events = this.#feed.events.map((e) => ({
      ...e,
      amount: e.amount !== undefined ? BigInt(e.amount) : undefined,
    }));
    this.#state = this.#build();
  }

  // -- observation -------------------------------------------------------------

  /** Immutable, replaced on every change. */
  state = (): AssetState => this.#state;

  #build(): AssetState {
    const f = this.#feed;
    return {
      flags: this.#flags,
      trustlines: { ...this.#trustlines },
      refreshedAt: this.#refreshedAt,
      feed: {
        events: this.#events,
        from: f.from,
        scannedTo: f.scannedTo,
        gap: f.gap,
        syncedAt: f.syncedAt,
        syncing: this.#syncing !== null,
        error: this.#feedError,
      },
    };
  }

  #changed(): void {
    this.#state = this.#build();
    this.#h.notify();
  }

  get #code(): string {
    return this.#h.record().assetCode;
  }

  /** The asset, once custody holds the Issuer's key. */
  get asset(): Asset | null {
    const issuer = this.#h.custody.address("issuer");
    return issuer ? new Asset(this.#code, issuer) : null;
  }

  /** The asset's SAC id, deployed or not (it is deterministic). */
  get sacId(): string | null {
    const a = this.asset;
    return a ? this.#h.classic.sacId(a) : null;
  }

  #need(): { asset: Asset; issuer: string } {
    const asset = this.asset;
    if (!asset) throw new Error("the Issuer has no account yet");
    return { asset, issuer: asset.getIssuer() };
  }

  #addr(name: AccountName): string {
    const a = this.#h.custody.address(name);
    if (!a) throw new Error(`${ACCOUNTS[name].label} has no account yet`);
    return a;
  }

  // -- reads ---------------------------------------------------------------------

  /** Read the Issuer's flags and every holder's trustline from the ledger. */
  async refresh(): Promise<void> {
    const asset = this.asset;
    if (!asset) return;
    const c = this.#h.custody;
    const named = HOLDERS.filter((n) => c.has(n));
    const [flags, tls] = await Promise.all([
      this.#h.classic.issuerFlags(asset.getIssuer()),
      this.#h.classic.trustlines(
        named.map((n) => c.address(n)!),
        asset,
      ),
    ]);
    this.#flags = flags;
    this.#trustlines = Object.fromEntries(named.map((n) => [n, tls.get(c.address(n)!) ?? null]));
    this.#refreshedAt = now();
    this.#changed();
  }

  /**
   * Read the SAC's events since the last sync (from the Issuer's flags the
   * first time) and keep them. Ledgers already out of RPC's retention are
   * recorded as a gap. One sync at a time; a second call joins the first.
   */
  syncFeed(): Promise<void> {
    if (!this.#syncing) {
      this.#syncing = this.#sync().finally(() => {
        this.#syncing = null;
        this.#changed();
      });
      this.#changed();
    }
    return this.#syncing;
  }

  async #sync(): Promise<void> {
    const since = this.#h.record().assetSince;
    const sac = this.sacId;
    if (!since || !sac) return;
    const f = this.#feed;
    f.from ??= since;
    let start = f.scannedTo ?? f.from;
    try {
      const { oldestLedger } = await this.#h.classic.server.getHealth();
      if (start < oldestLedger) {
        f.gap = { from: f.gap?.from ?? start, to: oldestLedger - 1 };
        start = oldestLedger;
      }
      const { events, latestLedger } = await this.#h.classic.sacEvents(sac, start);
      const byId = new Map(this.#events.map((e) => [e.id, e]));
      for (const e of events) byId.set(e.id, e);
      const merged = [...byId.values()].sort((a, b) => a.ledger - b.ledger || (a.id < b.id ? -1 : 1));
      this.#events = merged.slice(-MAX_FEED);
      f.scannedTo = latestLedger;
      f.syncedAt = now();
      f.events = this.#events.map((e) => ({ ...e, amount: e.amount?.toString() }));
      writeJson(this.#h.kv, this.#h.feedKey, f);
      this.#feedError = undefined;
    } catch (e) {
      this.#feedError = errText(e);
      throw e;
    }
  }

  // -- the Issuer ------------------------------------------------------------------

  /**
   * `SetOptions` with the mainnet asset's flags. Must precede the first
   * trustline, which copies the clawback flag when it is opened. Starts the
   * asset's history, and so Compliance's feed.
   */
  setFlags(): Promise<void> {
    const code = this.#code;
    return this.#h.run(
      {
        title: `Set ${code}'s flags`,
        layer: "classic",
        initiator: "issuer",
        steps: [
          {
            key: "request",
            lane: "initiator",
            label: "Request",
            title: `Set ${code}'s flags`,
            detail: "authorization required and revocable, clawback enabled: the mainnet asset's",
          },
          ...signedSteps("issuer", "SetOptions · AUTH_REQUIRED, AUTH_REVOCABLE, AUTH_CLAWBACK_ENABLED"),
        ],
      },
      async (op) => {
        const { issuer } = this.#need();
        if (flagsSet(await this.#h.classic.issuerFlags(issuer))) {
          this.#skipTx(op, "already set");
          this.#startHistory();
          return;
        }
        const sent = await op.signFor("issuer", SIGNED)(
          {
            summary: `Set ${code}'s flags`,
            items: ["SetOptions · set AUTH_REQUIRED, AUTH_REVOCABLE, AUTH_CLAWBACK_ENABLED"],
          },
          (s) => this.#h.classic.submit(s, [Classic.setIssuerFlags()]),
        );
        op.confirmed("confirmed", sent);
        this.#startHistory(sent.ledger);
      },
    );
  }

  /** Record where the asset's history starts: the flags, or (set before) the Issuer's creation. */
  #startHistory(ledger?: number): void {
    const r = this.#h.record();
    if (r.assetSince) return;
    r.assetSince = ledger ?? r.funding.find((f) => f.ledger && f.to.some((t) => t.name === "issuer"))?.ledger;
    this.#h.save();
  }

  /**
   * Make `name` a holder in one transaction: it opens its trustline, the
   * Issuer authorizes it. Its account is the space setup's; whatever is
   * already on the ledger is left out. A client gets {@link DEFAULT_CAP}
   * unless it has a cap.
   */
  onboard(name: HolderName): Promise<void> {
    const label = ACCOUNTS[name].label;
    const code = this.#code;
    return this.#h.run(
      {
        title: `Onboard ${label}`,
        layer: "classic",
        initiator: "issuer",
        steps: [
          {
            key: "request",
            lane: "initiator",
            label: "Request",
            title: `Onboard ${label}`,
            detail: "trustline and authorization, in one transaction",
          },
          {
            key: "holder",
            lane: "custody",
            label: `${label} · Custody approval`,
            title: `Signature request · ${label}`,
            detail: `ChangeTrust · ${code}`,
          },
          {
            key: "issuer",
            lane: "custody",
            label: "Issuer · Custody approval",
            title: "Signature request · Issuer",
            detail: `SetTrustLineFlags · authorize ${label}`,
          },
          { key: "signed", lane: "custody", label: "Signed" },
          { key: "confirmed", lane: "stellar", label: "Confirmed", title: `${label} may hold ${code}` },
        ],
      },
      async (op) => {
        const { asset, issuer } = this.#need();
        if (!flagsSet(await this.#h.classic.issuerFlags(issuer))) {
          throw new Error(`set ${code}'s flags first: a trustline copies the clawback flag when it is opened`);
        }
        const holder = this.#addr(name);
        const [exists, tl] = await Promise.all([
          this.#h.classic.exists(holder),
          this.#h.classic.trustline(holder, asset),
        ]);
        if (!exists) throw new Error(`${label} has no account on the ledger yet: resume the space's setup first`);

        const parts: Part[] = [];
        if (!tl) {
          parts.push({
            account: name,
            step: "holder",
            summary: `Onboard ${label}: open the ${code} trustline`,
            item: `ChangeTrust ${code}:${short(issuer)}`,
            op: Classic.changeTrust(asset, holder),
          });
        } else {
          op.skip("holder", "trustline already open");
        }
        if (!tl?.authorized) {
          parts.push({
            account: "issuer",
            step: "issuer",
            summary: `Onboard ${label}: authorize its trustline`,
            item: `SetTrustLineFlags ${label} · authorized`,
            op: Classic.setAuthorized(holder, asset, true, issuer),
          });
        } else {
          op.skip("issuer", "already authorized");
        }

        if (parts.length > 0) {
          const sent = await this.#signTogether(op, parts, (sessions) =>
            this.#h.classic.submitAs(
              sessions,
              parts.map((p) => p.op),
            ),
          );
          op.confirmed("confirmed", sent);
        } else {
          op.skip("signed");
          op.skip("confirmed", "already onboarded");
        }
        const r = this.#h.record();
        if (isClient(name) && r.caps[name] === undefined) {
          r.caps[name] = DEFAULT_CAP.toString();
          this.#h.save();
        }
      },
    );
  }

  /**
   * One transaction several accounts sign: each one's custody request in
   * turn, drawn on its own approval step (each may wait for Approve), then
   * every signature and the submission. Each request lists the whole
   * transaction, since a signature covers all of it.
   */
  #signTogether(op: Op, parts: Part[], fn: (sessions: SigningSession[]) => Promise<Submitted>): Promise<Submitted> {
    const items = parts.map((p) => `${p.item} · signed by ${ACCOUNTS[p.account].label}`);
    const next = (i: number, sessions: SigningSession[]): Promise<Submitted> => {
      if (i === parts.length) return fn(sessions);
      const p = parts[i];
      const last = i === parts.length - 1;
      return op.signFor(p.account, { approval: p.step, signed: "signed", submitted: last ? "confirmed" : undefined })(
        { summary: p.summary, items },
        (s) => next(i + 1, [...sessions, s]),
      );
    };
    return next(0, []);
  }

  /** The Issuer pays Treasury: the asset comes into being. */
  mint(stroops: bigint): Promise<void> {
    const amt = `${units(stroops)} ${this.#code}`;
    return this.#tx(stroops, {
      title: `Mint ${amt} to Treasury`,
      initiator: "issuer",
      detail: "a payment from the Issuer creates the asset",
      confirmed: `Payment · ${amt}, Issuer → Treasury`,
      items: [`Payment ${amt} → Treasury`],
      ops: ({ asset }) => [Classic.payAsset(this.#addr("treasury"), asset, stroops)],
    });
  }

  /** Freeze (`false`) or unfreeze a holder's trustline. */
  setAuthorized(name: HolderName, on: boolean): Promise<void> {
    const label = ACCOUNTS[name].label;
    const code = this.#code;
    return this.#tx(null, {
      title: `${on ? "Unfreeze" : "Freeze"} ${label}'s trustline`,
      initiator: "issuer",
      detail: on ? `${label} may send and receive ${code} again` : `${label} can neither send nor receive ${code}`,
      confirmed: `SetTrustLineFlags · ${label} ${on ? "authorized" : "not authorized"}`,
      items: [`SetTrustLineFlags ${label} · ${on ? "authorized" : "not authorized"}`],
      ops: ({ asset }) => [Classic.setAuthorized(this.#addr(name), asset, on)],
    });
  }

  /** Take `stroops` from a holder's trustline; the asset is burned. */
  clawback(name: HolderName, stroops: bigint): Promise<void> {
    const label = ACCOUNTS[name].label;
    const amt = `${units(stroops)} ${this.#code}`;
    return this.#tx(stroops, {
      title: `Claw back ${amt} from ${label}`,
      initiator: "issuer",
      detail: "taken from the trustline and burned",
      confirmed: `Clawback · ${amt} from ${label}`,
      items: [`Clawback ${amt} from ${label}`],
      ops: ({ asset }) => [Classic.clawback(this.#addr(name), asset, stroops)],
    });
  }

  /** Deploy the asset's SAC, the contract the confidential token will hold it through. */
  deploySac(): Promise<void> {
    const code = this.#code;
    return this.#h.run(
      {
        title: `Deploy the ${code} SAC`,
        layer: "classic",
        initiator: "issuer",
        steps: [
          {
            key: "request",
            lane: "initiator",
            label: "Request",
            title: `Deploy the ${code} SAC`,
            detail: "the asset's contract, through which the confidential token will hold it",
          },
          ...signedSteps("issuer", "createStellarAssetContract"),
        ],
      },
      async (op) => {
        const { asset, issuer } = this.#need();
        const id = this.#h.classic.sacId(asset);
        if (await this.#h.classic.contractExists(id)) {
          this.#skipTx(op, `already deployed · ${short(id)}`);
        } else {
          const { sent } = await op.signFor("issuer", SIGNED)(
            { summary: `Deploy the ${code} SAC`, items: [`createStellarAssetContract ${code}:${short(issuer)} → ${short(id)}`] },
            (s) => this.#h.classic.deploySac(s, asset),
          );
          op.confirmed("confirmed", sent ?? {}, { detail: `${short(id)}${sent ? ` · ledger ${sent.ledger}` : ""}` });
        }
        this.#h.record().contracts.sac = id;
        this.#h.save();
      },
    );
  }

  /** A client's cap, or none. Kept in the space record for Compliance; nothing on chain. */
  setCap(name: ClientName, stroops: bigint | null): void {
    if (stroops !== null && stroops <= 0n) throw new Error("a cap must be positive");
    const caps = this.#h.record().caps;
    if (stroops === null) delete caps[name];
    else caps[name] = stroops.toString();
    this.#h.save();
  }

  // -- holders ---------------------------------------------------------------------

  /** A holder pays another. */
  pay(from: HolderName, to: HolderName, stroops: bigint): Promise<void> {
    if (from === to) return Promise.reject(new Error("pay another account"));
    const [f, t] = [ACCOUNTS[from].label, ACCOUNTS[to].label];
    const amt = `${units(stroops)} ${this.#code}`;
    return this.#tx(stroops, {
      title: `${f} pays ${t} ${amt}`,
      initiator: from,
      detail: "trustline to trustline; the amount is public",
      confirmed: `Payment · ${amt}, ${f} → ${t}`,
      items: [`Payment ${amt} → ${t}`],
      ops: ({ asset }) => [Classic.payAsset(this.#addr(to), asset, stroops)],
    });
  }

  // -- shared ----------------------------------------------------------------------

  /** One transaction from the initiator's account: request, its approval, signature, ledger. */
  #tx(
    stroops: bigint | null,
    p: {
      title: string;
      initiator: AccountName;
      detail: string;
      confirmed: string;
      items: string[];
      ops: (a: { asset: Asset; issuer: string }) => xdr.Operation[];
    },
  ): Promise<void> {
    if (stroops !== null && stroops <= 0n) return Promise.reject(new Error("amount must be positive"));
    return this.#h.run(
      {
        title: p.title,
        layer: "classic",
        initiator: p.initiator,
        steps: [
          { key: "request", lane: "initiator", label: "Request", title: p.title, detail: p.detail },
          ...signedSteps(p.initiator, p.confirmed),
        ],
      },
      async (op) => {
        // Built before custody is asked, so a missing account fails without a request.
        const ops = p.ops(this.#need());
        const sent = await op.signFor(p.initiator, SIGNED)({ summary: p.title, items: p.items }, (s) =>
          this.#h.classic.submit(s, ops),
        );
        op.confirmed("confirmed", sent);
      },
    );
  }

  #skipTx(op: Op, why: string): void {
    op.skip("approval");
    op.skip("signed");
    op.skip("confirmed", why);
  }
}

// ---------------------------------------------------------------------------
// The feed, in words
// ---------------------------------------------------------------------------

export interface FeedLine {
  /** "Mint", "Transfer", "Deposit", "Frozen", … */
  kind: string;
  /** "Treasury → Client A", "Client A". */
  parties: string;
  amount?: bigint;
  /** Into the token (a deposit) or out of it (a withdrawal, a clawback in the token). */
  crossing?: "in" | "out";
  /** What it does: creates the asset, moves it, removes it, lets a holder hold it, or freezes one. */
  tone: "issue" | "move" | "remove" | "auth" | "freeze";
}

/**
 * One SAC event as Compliance reads it. `name` labels an address; `token` is
 * the confidential token's id once deployed: a transfer to it is a deposit,
 * from it a withdrawal, and its burn (a transfer to the Issuer) a clawback
 * in the token.
 */
export function describeFeedEvent(ev: SacEvent, name: (address?: string) => string, token?: string): FeedLine {
  const amount = ev.amount;
  switch (ev.type) {
    case "mint":
      return { kind: "Mint", parties: `Issuer → ${name(ev.to)}`, amount, tone: "issue" };
    case "burn":
      if (token && ev.from === token) {
        return { kind: "Clawback in the token", parties: `${name(ev.from)} → Issuer, burned`, amount, crossing: "out", tone: "remove" };
      }
      return { kind: "Burn", parties: `${name(ev.from)} → Issuer`, amount, tone: "remove" };
    case "clawback":
      return { kind: "Clawback", parties: `${name(ev.from)}, burned`, amount, tone: "remove" };
    case "transfer":
      if (token && ev.to === token) {
        return { kind: "Deposit", parties: `${name(ev.from)} → ${name(ev.to)}`, amount, crossing: "in", tone: "move" };
      }
      if (token && ev.from === token) {
        return { kind: "Withdrawal", parties: `${name(ev.from)} → ${name(ev.to)}`, amount, crossing: "out", tone: "move" };
      }
      return { kind: "Transfer", parties: `${name(ev.from)} → ${name(ev.to)}`, amount, tone: "move" };
    case "set_authorized":
      return ev.authorized
        ? { kind: "Authorized", parties: name(ev.to), tone: "auth" }
        : { kind: "Frozen", parties: name(ev.to), tone: "freeze" };
    default:
      return {
        kind: ev.topic || "event",
        parties: [ev.from, ev.to].filter(Boolean).map(name).join(" → "),
        amount,
        tone: "move",
      };
  }
}
