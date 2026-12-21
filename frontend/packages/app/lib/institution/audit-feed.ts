/**
 * Compliance's feed: every event of the space's token, opened with the audit
 * key. Anyone reading the chain sees who registered, deposited, merged,
 * transferred, withdrew, was frozen or clawed back; the amounts of deposits,
 * withdrawals and clawbacks are public too. A transfer's amount is not: it
 * travels in ciphertexts only the recipient and the auditor open. Compliance
 * decrypts each, and from a transfer or a withdrawal also the sender's
 * spendable balance after it.
 *
 * Each line says what its one event reveals. The standing balances come from
 * the auditor engine (`compliance.ts`), which folds the same events into the
 * openings a clawback proof needs.
 *
 * Lines are decrypted as they arrive and kept in the space's storage, the last
 * {@link MAX_AUDIT_LINES}. RPC keeps events for about seven days: a range that
 * left it before this browser read it is recorded as a gap.
 */

import {
  auditRecovered,
  auditTransfer,
  auditWithdraw,
  cursorLedger,
  fetchEvents,
  type ChainClient,
  type ConfidentialEvent,
} from "stellar-confidential-token-sdk";

import { errMsg } from "../err";
import { readJson, writeJson, type KV } from "./storage";

export const MAX_AUDIT_LINES = 500;

/** Every amount and balance is range-checked to 127 bits by the circuits; past it, a wrong key. */
const MAX_AMOUNT = 1n << 127n;

/** One event of the token as Compliance reads it. */
export interface AuditLine {
  /** The event's source-independent id. */
  id: string;
  ledger: number;
  txHash: string;
  type: ConfidentialEvent["type"];
  /** The account a one-party event names: register, merge, freeze, clawback. */
  account?: string;
  /** A deposit's, transfer's, withdrawal's or recovery's parties. */
  from?: string;
  to?: string;
  /**
   * What moved: public in the event (deposit, withdrawal, clawback) or
   * decrypted (transfer, recovery). Null: it did not decrypt under the audit
   * key. Absent where nothing moves.
   */
  amount?: bigint | null;
  /** The amount is in the event for anyone to read. */
  public?: boolean;
  /** The sender's spendable balance after the event, which a transfer or withdrawal reveals to the auditor. */
  senderBalance?: bigint;
  /** A clawback's destination; null: left in the pool. */
  destination?: string | null;
  /** A registration under another auditor id, or a configuration change. */
  note?: string;
}

/** {@link AuditLine} with its bigints as strings, as stored. */
type StoredLine = Omit<AuditLine, "amount" | "senderBalance"> & { amount?: string | null; senderBalance?: string };

interface Stored {
  v: 1;
  /** The RPC resume cursor. */
  cursor?: string;
  /** The first ledger the feed covers: the token's deploy. */
  from?: number;
  scannedTo?: number;
  gap?: { from: number; to: number };
  syncedAt?: string;
  lines: StoredLine[];
}

export interface AuditFeedState {
  /** Oldest first. */
  lines: readonly AuditLine[];
  from?: number;
  scannedTo?: number;
  /** Ledgers that left RPC's retention before this browser read them. */
  gap?: { from: number; to: number };
  syncedAt?: string;
  syncing: boolean;
  error?: string;
}

/** Open one event with the audit secret `k`. */
export function auditLine(ev: ConfidentialEvent, k: bigint): AuditLine {
  const base = { id: ev.cursor, ledger: ev.ledger, txHash: ev.txHash, type: ev.type };
  switch (ev.type) {
    case "register":
      return {
        ...base,
        account: ev.account,
        note: ev.auditorId === 0 ? undefined : `under auditor ${ev.auditorId}, not Compliance's`,
      };
    case "deposit":
      return { ...base, from: ev.from, to: ev.to, amount: ev.amount, public: true };
    case "merge":
      return { ...base, account: ev.account };
    case "withdraw": {
      const { senderBalance } = auditWithdraw(k, ev);
      return {
        ...base,
        from: ev.from,
        to: ev.to,
        amount: ev.amount,
        public: true,
        senderBalance: senderBalance < MAX_AMOUNT ? senderBalance : undefined,
      };
    }
    case "transfer": {
      const d = auditTransfer(k, ev);
      const ok = d.channelsAgree && d.amount < MAX_AMOUNT;
      return {
        ...base,
        from: ev.from,
        to: ev.to,
        amount: ok ? d.amount : null,
        senderBalance: ok && d.senderBalance < MAX_AMOUNT ? d.senderBalance : undefined,
      };
    }
    case "clawback":
      return { ...base, account: ev.account, amount: ev.amount, public: true, destination: ev.destination };
    case "recovered": {
      const d = auditRecovered(k, ev);
      return { ...base, from: ev.from, to: ev.to, amount: d.amount < MAX_AMOUNT ? d.amount : null };
    }
    case "set_spender":
    case "revoke_spender":
      return { ...base, account: ev.account, to: ev.spender };
    case "spender_transfer":
      return { ...base, from: ev.from, to: ev.to };
    case "compliance_config_changed":
      return { ...base, note: `policy ${ev.policy ?? "none"}, SAC passthrough ${ev.sacPassthrough ? "on" : "off"}` };
    case "permissioned_config_changed":
      return { ...base, note: `auditor ${ev.auditorId}, approver ${ev.approver ?? "none"}` };
    default:
      return { ...base, account: "account" in ev ? ev.account : undefined };
  }
}

function toStored(l: AuditLine): StoredLine {
  return {
    ...l,
    amount: l.amount === undefined || l.amount === null ? l.amount : l.amount.toString(),
    senderBalance: l.senderBalance?.toString(),
  };
}

function fromStored(l: StoredLine): AuditLine {
  return {
    ...l,
    amount: l.amount === undefined || l.amount === null ? l.amount : BigInt(l.amount),
    senderBalance: l.senderBalance === undefined ? undefined : BigInt(l.senderBalance),
  };
}

export interface AuditFeedConfig {
  /** The space's token client: its events are read. */
  client: ChainClient;
  kv: KV;
  key: string;
  /** The audit secret `k`. */
  auditSecret: bigint;
  /** The token's deploy ledger. */
  fromLedger: number;
}

export class AuditFeed {
  readonly #c: AuditFeedConfig;
  #stored: Stored;
  #lines: AuditLine[];
  #syncing: Promise<void> | null = null;
  #error?: string;
  #state: AuditFeedState;
  readonly #listeners = new Set<() => void>();

  constructor(cfg: AuditFeedConfig) {
    this.#c = cfg;
    const s = readJson<Stored>(cfg.kv, cfg.key);
    this.#stored = s?.v === 1 ? s : { v: 1, lines: [] };
    this.#lines = this.#stored.lines.map(fromStored);
    this.#state = this.#build();
  }

  /** Immutable, replaced on every change. */
  state = (): AuditFeedState => this.#state;

  onChange(fn: () => void): void {
    this.#listeners.add(fn);
  }

  #build(): AuditFeedState {
    const f = this.#stored;
    return {
      lines: this.#lines,
      from: f.from,
      scannedTo: f.scannedTo,
      gap: f.gap,
      syncedAt: f.syncedAt,
      syncing: this.#syncing !== null,
      error: this.#error,
    };
  }

  #changed(): void {
    this.#state = this.#build();
    for (const fn of this.#listeners) fn();
  }

  /** Read and open the token's events since the last sync. One at a time; a second call joins the first. */
  sync(): Promise<void> {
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
    const { client, auditSecret: k } = this.#c;
    const contractId = client.cfg.contracts.token;
    const f = this.#stored;
    f.from ??= this.#c.fromLedger;
    try {
      // Without a cursor, from the start again: lines already held are kept, by id.
      const resumeAt = f.cursor ? cursorLedger(f.cursor) + 1 : f.from;
      // One ledger inside RPC's retention floor, so the start cannot age out during the call.
      const floor = (await client.server.getHealth()).oldestLedger + 1;
      let res;
      if (resumeAt < floor) {
        // The first ledger not read yet; without a cursor, what was scanned counts as read.
        const unread = f.cursor ? resumeAt : (f.scannedTo ?? f.from - 1) + 1;
        if (unread < floor) f.gap = { from: f.gap?.from ?? unread, to: floor - 1 };
        delete f.cursor;
        res = await fetchEvents(client, { startLedger: floor, contractId });
      } else if (f.cursor) {
        res = await fetchEvents(client, { startCursor: f.cursor, contractId });
      } else {
        res = await fetchEvents(client, { startLedger: resumeAt, contractId });
      }
      const byId = new Map(this.#lines.map((l) => [l.id, l]));
      for (const ev of res.events) if (!byId.has(ev.cursor)) byId.set(ev.cursor, auditLine(ev, k));
      // Stable: a ledger's events keep their order.
      this.#lines = [...byId.values()].sort((a, b) => a.ledger - b.ledger).slice(-MAX_AUDIT_LINES);
      if (res.cursor) f.cursor = res.cursor;
      f.scannedTo = Math.max(f.scannedTo ?? 0, res.latestLedger);
      f.syncedAt = new Date().toISOString();
      f.lines = this.#lines.map(toStored);
      writeJson(this.#c.kv, this.#c.key, f);
      this.#error = undefined;
    } catch (e) {
      this.#error = errMsg(e);
      throw e;
    }
  }
}
