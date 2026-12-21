/**
 * Classic Stellar operations for the institution space, submitted through the
 * Soroban RPC (`sendTransaction` takes any envelope) so the page needs no
 * Horizon. Every transaction is built after custody approved the request and
 * signed through its session, so a wait for Approve never ages a transaction.
 *
 * Also Soroban host functions submitted without the SDK's `ChainClient.invoke`:
 * the asset's SAC deploy, and the factory call that deploys the token, whose
 * ledger and return value the space records.
 *
 * Amounts are bigint stroops of the asset (7 decimals) everywhere except the
 * classic operation builders, which take them and format the decimal string
 * the XDR wants.
 */

import {
  Address,
  Asset,
  AuthClawbackEnabledFlag,
  AuthRequiredFlag,
  AuthRevocableFlag,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import type { SigningSession } from "./custody";
import { DECIMALS, UNIT } from "./network";

export interface Network {
  name: "testnet";
  rpcUrl: string;
  passphrase: string;
  friendbotUrl: string;
}

export const TESTNET: Network = {
  name: "testnet",
  rpcUrl: "https://soroban-testnet.stellar.org",
  passphrase: Networks.TESTNET,
  friendbotUrl: "https://friendbot.stellar.org",
};

/** Max inclusion fee per operation, in stroops (0.01 XLM); classic txs pay the going rate up to it. */
const FEE_PER_OP = "100000";
const TX_TIMEOUT_S = 120;

export interface Submitted {
  hash: string;
  ledger: number;
}

/** A Soroban host function's outcome: {@link Submitted} plus its return value. */
export interface HostSubmitted extends Submitted {
  returnValue?: xdr.ScVal;
}

/** A classic trustline's state for one asset. */
export interface Trustline {
  /** Stroops. */
  balance: bigint;
  /** Stroops. */
  limit: bigint;
  /** `AUTHORIZED_FLAG`: may hold, send and receive. Cleared = frozen. */
  authorized: boolean;
  /** `TRUSTLINE_CLAWBACK_ENABLED_FLAG`, copied from the issuer at creation. */
  clawbackEnabled: boolean;
}

/** The issuer flags the space sets, those of the mainnet asset it mirrors. */
export interface IssuerFlags {
  authRequired: boolean;
  authRevocable: boolean;
  authImmutable: boolean;
  authClawbackEnabled: boolean;
}

/**
 * One event of the asset's SAC. Classic operations on the asset show up here
 * too (CAP-67): a payment as `transfer`, a payment from the issuer as `mint`,
 * to the issuer as `burn`, a `Clawback` as `clawback`, `SetTrustLineFlags` as
 * `set_authorized`.
 */
export interface SacEvent {
  id: string;
  ledger: number;
  /** When the ledger closed, ISO. */
  at?: string;
  txHash: string;
  type: "transfer" | "mint" | "burn" | "clawback" | "set_authorized" | "other";
  /** The topic symbol as emitted. */
  topic: string;
  /** Debited, where the event has one. */
  from?: string;
  /** Credited, where the event has one. */
  to?: string;
  /** Stroops; absent for `set_authorized`. */
  amount?: bigint;
  /** `set_authorized` only. */
  authorized?: boolean;
}

/** Whether the three flags the space sets are on. */
export function flagsSet(f: IssuerFlags | null | undefined): boolean {
  return !!f && f.authRequired && f.authRevocable && f.authClawbackEnabled;
}

const TRUSTLINE_AUTHORIZED = 1;
const TRUSTLINE_CLAWBACK_ENABLED = 4;

/** Stroops → the 7-decimal string classic operations take. */
export function toClassicAmount(stroops: bigint): string {
  if (stroops <= 0n) throw new Error("amount must be positive");
  const whole = stroops / UNIT;
  const frac = (stroops % UNIT).toString().padStart(DECIMALS, "0");
  return `${whole}.${frac}`;
}

export class ClassicTxError extends Error {
  constructor(
    message: string,
    readonly hash?: string,
  ) {
    super(message);
    this.name = "ClassicTxError";
  }
}

/** What the result codes the space runs into mean, in its terms. */
const RESULT_TEXT: Record<string, string> = {
  paymentUnderfunded: "the sender holds less than that",
  paymentSrcNotAuthorized: "the sender's trustline is frozen",
  paymentNotAuthorized: "the recipient's trustline is frozen",
  paymentNoTrust: "the recipient has no trustline",
  paymentSrcNoTrust: "the sender has no trustline",
  paymentLineFull: "the recipient's trustline limit is reached",
  clawbackUnderfunded: "the holder holds less than that",
  clawbackNotClawbackEnabled: "the trustline was opened before clawback was enabled",
  clawbackNoTrust: "the holder has no trustline",
  setTrustLineFlagsCantRevoke: "the issuer is not AUTH_REVOCABLE",
  setTrustLineFlagsNoTrustLine: "the holder has no trustline",
  createAccountAlreadyExist: "the account already exists",
  opLowReserve: "the account lacks the XLM reserve",
  changeTrustLowReserve: "the account lacks the XLM reserve for a trustline",
  opBadAuth: "a signature is missing or wrong",
  txBadSeq: "the sequence number moved; try again",
  txInsufficientBalance: "the source lacks XLM for the fee",
};

/** `txFailed: paymentUnderfunded (the sender holds less than that)` and the like, from a result XDR. */
export function describeTxResult(r: xdr.TransactionResult): string {
  const explain = (code: string) => (RESULT_TEXT[code] ? `${code} (${RESULT_TEXT[code]})` : code);
  try {
    const res = r.result();
    const code = res.switch().name;
    if (code !== "txFailed" && code !== "txSuccess") return explain(code);
    const ops = res.results().map((o) => {
      if (o.switch().name !== "opInner") return o.switch().name;
      const inner = o.tr().value() as unknown as { switch(): { name: string } };
      return inner.switch().name;
    });
    // A failed transaction lists every operation; the successful ones only add noise.
    const failed = ops.filter((c) => !/Success$/.test(c));
    return `${code}: ${(failed.length ? failed : ops).map(explain).join(", ")}`;
  } catch {
    return "transaction failed";
  }
}

function accountKey(address: string): xdr.LedgerKey {
  return xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(address).xdrAccountId() }));
}

export class Classic {
  readonly server: rpc.Server;

  constructor(readonly net: Network = TESTNET) {
    this.server = new rpc.Server(net.rpcUrl);
  }

  /** XLM balances in stroops; `null` for an address with no account on the ledger. */
  async xlmBalances(addresses: string[]): Promise<Map<string, bigint | null>> {
    const out = new Map<string, bigint | null>(addresses.map((a) => [a, null]));
    if (addresses.length === 0) return out;
    const res = await this.server.getLedgerEntries(...addresses.map(accountKey));
    for (const e of res.entries) {
      const acct = e.val.account();
      const addr = StrKey.encodeEd25519PublicKey(acct.accountId().ed25519());
      out.set(addr, BigInt(acct.balance().toString()));
    }
    return out;
  }

  async exists(address: string): Promise<boolean> {
    return (await this.xlmBalances([address])).get(address) !== null;
  }

  /**
   * Fund a fresh account from friendbot (10,000 XLM on testnet), then wait
   * until the RPC sees it. Returns the funding transaction's hash when
   * friendbot reports one.
   */
  async friendbot(address: string): Promise<{ hash?: string }> {
    const res = await fetch(`${this.net.friendbotUrl}/?addr=${encodeURIComponent(address)}`);
    let hash: string | undefined;
    if (res.ok) {
      const body = (await res.json().catch(() => ({}))) as { hash?: string; id?: string };
      hash = body.hash ?? body.id;
    } else {
      const text = await res.text().catch(() => "");
      // Already funded is fine: setup is resumable.
      if (!/already|op_already_exists|createAccountAlreadyExist/i.test(text)) {
        throw new Error(`friendbot refused to fund ${address} (HTTP ${res.status})`);
      }
    }
    for (let i = 0; i < 15; i++) {
      if (await this.exists(address)) return { hash };
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error(`friendbot funded ${address} but the RPC does not show the account yet; retry in a moment`);
  }

  /**
   * Build a transaction from `source`'s current sequence, sign it through the
   * custody session, submit and wait for the ledger.
   */
  async submit(session: SigningSession, ops: xdr.Operation[]): Promise<Submitted> {
    return this.submitAs([session], ops);
  }

  /**
   * {@link submit} with several signers: the first is the source (it pays the
   * fee and its sequence number is used), each signs in order. An operation
   * of another signer names it as its `source`; that account may be created
   * by an earlier operation of the same transaction, since its own key
   * signing is what validation checks.
   */
  async submitAs(sessions: SigningSession[], ops: xdr.Operation[]): Promise<Submitted> {
    if (sessions.length === 0) throw new Error("no signer");
    const account = await this.server.getAccount(sessions[0].address);
    const b = new TransactionBuilder(account, { fee: FEE_PER_OP, networkPassphrase: this.net.passphrase });
    for (const op of ops) b.addOperation(op);
    const tx = b.setTimeout(TX_TIMEOUT_S).build();
    for (const s of sessions) s.signTransaction(tx);
    const { hash, ledger } = await this.#send(tx);
    return { hash, ledger };
  }

  /**
   * Submit one Soroban host function from `session`'s account: simulate (which
   * sizes the footprint and records the source's own authorization), sign,
   * send, wait. For deploys, which only the source authorizes; other
   * contract calls go through the SDK's `ChainClient.invoke`, which also
   * handles a second party's authorization.
   */
  async invokeHost(session: SigningSession, op: xdr.Operation): Promise<HostSubmitted> {
    const account = await this.server.getAccount(session.address);
    const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: this.net.passphrase })
      .addOperation(op)
      .setTimeout(TX_TIMEOUT_S)
      .build();
    let prepared;
    try {
      prepared = await this.server.prepareTransaction(tx);
    } catch (e) {
      throw new ClassicTxError(`simulation failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    session.signTransaction(prepared);
    return this.#send(prepared);
  }

  async #send(tx: Parameters<rpc.Server["sendTransaction"]>[0]): Promise<HostSubmitted> {
    const sent = await this.server.sendTransaction(tx);
    if (sent.status === "ERROR") {
      throw new ClassicTxError(
        sent.errorResult ? describeTxResult(sent.errorResult) : "rejected by the RPC",
        sent.hash,
      );
    }
    if (sent.status === "TRY_AGAIN_LATER") throw new ClassicTxError("the network is busy, try again", sent.hash);

    const res = await this.server.pollTransaction(sent.hash, { attempts: 30 });
    if (res.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return { hash: sent.hash, ledger: res.ledger, returnValue: res.returnValue };
    }
    if (res.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new ClassicTxError(describeTxResult(res.resultXdr), sent.hash);
    }
    throw new ClassicTxError("not confirmed within 30 s; check the explorer", sent.hash);
  }

  // -- deploys -----------------------------------------------------------------

  /** Whether a contract instance exists at `contractId`. */
  async contractExists(contractId: string): Promise<boolean> {
    const key = xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: new Address(contractId).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent(),
      }),
    );
    return (await this.server.getLedgerEntries(key)).entries.length > 0;
  }

  /** The asset's SAC id, whether or not it is deployed (it is deterministic). */
  sacId(asset: Asset): string {
    return asset.contractId(this.net.passphrase);
  }

  /** Deploy the asset's SAC from `session`'s account unless it exists; returns its id. */
  async deploySac(session: SigningSession, asset: Asset): Promise<{ id: string; sent?: HostSubmitted }> {
    const id = this.sacId(asset);
    if (await this.contractExists(id)) return { id };
    const sent = await this.invokeHost(session, Operation.createStellarAssetContract({ asset }));
    return { id, sent };
  }

  // -- the asset ----------------------------------------------------------------

  async issuerFlags(issuer: string): Promise<IssuerFlags | null> {
    const res = await this.server.getLedgerEntries(accountKey(issuer));
    const acct = res.entries[0]?.val.account();
    if (!acct) return null;
    const f = acct.flags();
    return {
      authRequired: (f & AuthRequiredFlag) !== 0,
      authRevocable: (f & AuthRevocableFlag) !== 0,
      authImmutable: (f & 4) !== 0,
      authClawbackEnabled: (f & AuthClawbackEnabledFlag) !== 0,
    };
  }

  /** Each address's trustline for `asset`; `null` where there is none. */
  async trustlines(addresses: string[], asset: Asset): Promise<Map<string, Trustline | null>> {
    const out = new Map<string, Trustline | null>(addresses.map((a) => [a, null]));
    if (addresses.length === 0) return out;
    const keys = addresses.map((a) =>
      xdr.LedgerKey.trustline(
        new xdr.LedgerKeyTrustLine({
          accountId: Keypair.fromPublicKey(a).xdrAccountId(),
          asset: asset.toTrustLineXDRObject(),
        }),
      ),
    );
    const res = await this.server.getLedgerEntries(...keys);
    for (const e of res.entries) {
      const tl = e.val.trustLine();
      const addr = StrKey.encodeEd25519PublicKey(tl.accountId().ed25519());
      const flags = tl.flags();
      out.set(addr, {
        balance: BigInt(tl.balance().toString()),
        limit: BigInt(tl.limit().toString()),
        authorized: (flags & TRUSTLINE_AUTHORIZED) !== 0,
        clawbackEnabled: (flags & TRUSTLINE_CLAWBACK_ENABLED) !== 0,
      });
    }
    return out;
  }

  async trustline(address: string, asset: Asset): Promise<Trustline | null> {
    return (await this.trustlines([address], asset)).get(address) ?? null;
  }

  /**
   * The SAC's events from `startLedger` on, oldest first. Pages until the
   * cursor reaches the latest ledger: `getEvents` scans a bounded window per
   * request, so a short page does not mean the end.
   */
  async sacEvents(sac: string, startLedger: number): Promise<{ events: SacEvent[]; latestLedger: number }> {
    const events: SacEvent[] = [];
    const filters = [{ type: "contract" as const, contractIds: [sac] }];
    let cursor: string | undefined;
    for (let page = 0; page < 100; page++) {
      const res = cursor
        ? await this.server.getEvents({ cursor, filters, limit: 200 })
        : await this.server.getEvents({ startLedger, filters, limit: 200 });
      for (const ev of res.events) events.push(parseSacEvent(ev));
      // The returned cursor marks the end of the scanned range (`<toid>-<i>`,
      // toid = ledger << 32 | …): done once it reaches the head.
      if (!res.cursor || res.cursor === cursor) return { events, latestLedger: res.latestLedger };
      if (Number(BigInt(res.cursor.split("-")[0]!) >> 32n) >= res.latestLedger) {
        return { events, latestLedger: res.latestLedger };
      }
      cursor = res.cursor;
    }
    throw new Error("too many SAC event pages; narrow the start ledger");
  }

  // -- operation builders -------------------------------------------------------

  /** Amount in whole XLM. `source` defaults to the transaction's. */
  static createAccount(destination: string, xlm: bigint, source?: string): xdr.Operation {
    return Operation.createAccount({ destination, startingBalance: xlm.toString(), source });
  }

  /** Amount in whole XLM. */
  static payXlm(destination: string, xlm: bigint): xdr.Operation {
    return Operation.payment({ destination, asset: Asset.native(), amount: xlm.toString() });
  }

  /**
   * The issuer's `SetOptions` for the flags of the mainnet asset:
   * authorization required and revocable, clawback enabled. Must precede the
   * first trustline, which copies the clawback flag when it is created.
   */
  static setIssuerFlags(): xdr.Operation {
    const flags = AuthRequiredFlag | AuthRevocableFlag | AuthClawbackEnabledFlag;
    return Operation.setOptions({ setFlags: flags as Parameters<typeof Operation.setOptions>[0]["setFlags"] });
  }

  /** The holder opens its trustline (unauthorized until the issuer says so). */
  static changeTrust(asset: Asset, source?: string): xdr.Operation {
    return Operation.changeTrust({ asset, source });
  }

  /** The issuer authorizes (or, with `false`, freezes) a holder's trustline. */
  static setAuthorized(trustor: string, asset: Asset, authorized: boolean, source?: string): xdr.Operation {
    return Operation.setTrustLineFlags({ trustor, asset, flags: { authorized }, source });
  }

  /** A payment of the asset; from the issuer it is a mint, to the issuer a burn. */
  static payAsset(destination: string, asset: Asset, stroops: bigint): xdr.Operation {
    return Operation.payment({ destination, asset, amount: toClassicAmount(stroops) });
  }

  /** The issuer claws `stroops` back from `from`'s trustline. */
  static clawback(from: string, asset: Asset, stroops: bigint): xdr.Operation {
    return Operation.clawback({ from, asset, amount: toClassicAmount(stroops) });
  }
}

function addressOf(v: xdr.ScVal | undefined): string | undefined {
  if (!v || v.switch().name !== "scvAddress") return undefined;
  return Address.fromScVal(v).toString();
}

/** Topics `[sym, …addresses, asset]`; data `i128` or `{ amount, to_muxed_id }`, or `bool`. */
function parseSacEvent(ev: rpc.Api.EventResponse): SacEvent {
  const topic = ev.topic[0]?.switch().name === "scvSymbol" ? ev.topic[0].sym().toString() : "";
  const addrs = ev.topic.slice(1).map(addressOf);
  const base = { id: ev.id, ledger: ev.ledger, at: ev.ledgerClosedAt || undefined, txHash: ev.txHash, topic };
  let amount: bigint | undefined;
  let authorized: boolean | undefined;
  const data = ev.value;
  if (data.switch().name === "scvI128") amount = BigInt(scValToNative(data) as bigint);
  else if (data.switch().name === "scvMap") {
    const m = scValToNative(data) as { amount?: bigint };
    if (m.amount !== undefined) amount = BigInt(m.amount);
  } else if (data.switch().name === "scvBool") authorized = data.b();
  switch (topic) {
    case "transfer":
      return { ...base, type: "transfer", from: addrs[0], to: addrs[1], amount };
    case "mint":
      // CAP-67 dropped the admin topic: [mint, to, asset]; older form [mint, admin, to, asset].
      return { ...base, type: "mint", to: addrs.length >= 3 ? addrs[1] : addrs[0], amount };
    case "burn":
      return { ...base, type: "burn", from: addrs[0], amount };
    case "clawback":
      return { ...base, type: "clawback", from: addrs.length >= 3 ? addrs[1] : addrs[0], amount };
    case "set_authorized":
      return { ...base, type: "set_authorized", to: addrs[0], authorized };
    default:
      return { ...base, type: "other", amount };
  }
}
