/**
 * The institution space end to end on testnet, headless: the same
 * packages/app/lib/institution modules the page uses, with the custody mock in
 * memory on auto-approve.
 *
 *   setup      automatic, with auto-approve off (the setup passes its own
 *              approvals): Ops from friendbot; Ops creates the other five
 *              accounts in one transaction; issuer flags; onboard Treasury,
 *              Client A and Client B (trustline and authorization in one
 *              transaction each); SAC deploy; the token in one factory
 *              transaction (auditor registry + Compliance's key, allowlist,
 *              permissioned token, three roles, SAC set_authorized(token));
 *              allow all three; register Treasury
 *   classic    mint 10,000 to Treasury → Treasury pays Client A 300
 *   holders    the clients register; Treasury deposits 5,000 and merges
 *   approvals  Treasury → Client A 500 passes the cap (300 + 0 + 0 + 500 ≤ 1,000);
 *              a further 450 is refused (300 + 0 + 500 + 450 > 1,000) and
 *              nothing is submitted
 *   withdraw   Client A merges and withdraws 100 to its trustline
 *   clawback   refused while Client A is not frozen in the token; the Issuer
 *              freezes it; a clawback of 1,000 is refused by Compliance
 *              (400 + 0 < 1,000, nothing proven); one of 150 is checked,
 *              proven by Compliance and submitted by the Issuer
 *   compliance Compliance's decrypted feed and its view of each holder
 *   two freezes  a classic trustline freeze also stops Client A in the token
 *              (SAC passthrough); a classic clawback of 50
 *   events     the space's feed of SAC events shows both layers' crossings
 *
 * Both layers run through `space.asset` and `space.token`, the operations the
 * page runs.
 * Prints the XLM each step cost each account, and proving times.
 *
 * Usage: pnpm e2e:institution (after pnpm deploy:institution)
 */

import { Address, scValToNative } from "@stellar/stellar-sdk";
import {
  CircuitProver,
  TOKEN_ROLES,
  hasRole,
  isFrozen,
  parseContractErrorCode,
  readPermissionedConfig,
  type ChainClient,
} from "stellar-confidential-token-sdk";
import { loadCircuit } from "stellar-confidential-token-sdk/proving/artifacts";

import { capOf, describeFeedEvent } from "../packages/app/lib/institution/asset.js";
import { ACCOUNTS, ACCOUNT_NAMES, HOLDERS, type AccountName } from "../packages/app/lib/institution/custody.js";
import { ComplianceRefusedError, capStanding } from "../packages/app/lib/institution/compliance.js";
import type { ProverFor, SpaceCircuit } from "../packages/app/lib/institution/holder.js";
import { UNIT } from "../packages/app/lib/institution/network.js";
import { Space } from "../packages/app/lib/institution/space.js";
import { MemoryKV } from "../packages/app/lib/institution/storage.js";

const u = (whole: number) => BigInt(whole) * UNIT;
const fmt = (stroops: bigint) => {
  const neg = stroops < 0n;
  const a = neg ? -stroops : stroops;
  const s = `${a / UNIT}.${(a % UNIT).toString().padStart(7, "0")}`.replace(/\.?0+$/, "");
  return (neg ? "-" : "") + s;
};

// ---------------------------------------------------------------------------
// Step bookkeeping: XLM spent per account per step, and wall time
// ---------------------------------------------------------------------------

interface StepCost {
  step: string;
  seconds: number;
  /** Stroops of XLM per account; negative = spent. */
  delta: Partial<Record<AccountName, bigint>>;
}

const costs: StepCost[] = [];
const proving: { circuit: SpaceCircuit; seconds: number }[] = [];

/** A prover that records how long each proof took. */
class TimedProver extends CircuitProver {
  constructor(readonly circuit: SpaceCircuit) {
    super(loadCircuit(circuit));
  }
  override async prove(inputs: Parameters<CircuitProver["prove"]>[0]): ReturnType<CircuitProver["prove"]> {
    const t0 = Date.now();
    const r = await super.prove(inputs);
    proving.push({ circuit: this.circuit, seconds: (Date.now() - t0) / 1000 });
    return r;
  }
}

async function main(): Promise<void> {
  const provers = new Map<SpaceCircuit, CircuitProver>();
  const proverFor: ProverFor = (name) => {
    let p = provers.get(name);
    if (!p) provers.set(name, (p = new TimedProver(name)));
    return p;
  };
  const kv = new MemoryKV();
  const space = Space.create(kv, { assetCode: "DEMO", mode: "auto" }, { provers: proverFor });
  const { custody, classic } = space;

  async function xlm(): Promise<Partial<Record<AccountName, bigint>>> {
    const named = ACCOUNT_NAMES.filter((n) => custody.has(n));
    const got = await classic.xlmBalances(named.map((n) => custody.address(n)!));
    return Object.fromEntries(named.map((n) => [n, got.get(custody.address(n)!) ?? 0n]));
  }

  async function step<T>(name: string, fn: () => Promise<T>): Promise<T> {
    console.log(`\n[${name}]`);
    const before = await xlm();
    const t0 = Date.now();
    const out = await fn();
    const seconds = (Date.now() - t0) / 1000;
    const after = await xlm();
    const delta: StepCost["delta"] = {};
    for (const n of ACCOUNT_NAMES) {
      if (after[n] === undefined) continue;
      const d = after[n]! - (before[n] ?? 0n);
      if (d !== 0n) delta[n] = d;
    }
    costs.push({ step: name, seconds, delta });
    return out;
  }

  try {
    // -- setup ---------------------------------------------------------------
    // Auto-approve stays off: a gated request the setup did not pass itself
    // would wait for a person, and the timeout says so.
    await step("setup: automatic, up to Treasury registered", () =>
      Promise.race([
        space.setUp(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("the automatic setup waited for an approval")), 8 * 60_000).unref(),
        ),
      ]),
    );
    const addr = (n: AccountName) => custody.address(n)!;
    const issuer = addr("issuer");
    const asset = space.asset.asset!;
    {
      const v = space.view();
      assert(v.setupComplete && !!v.record.setup.autoDone && v.setupProgress === null, `setup ${show(v.record.setup)}`);
      const ops = [...space.operations.view().log].reverse().map((o) => o.title);
      console.log(`  ${ops.length} operations: ${ops.join(" → ")}`);
      const reqs = custody.view().requests;
      assert(!custody.view().autoApprove, "the setup turned auto-approve on");
      assert(
        reqs.every((r) => r.status === "completed" && r.approval !== "manual"),
        `custody requests ${show(reqs.map((r) => [r.account, r.status, r.approval]))}`,
      );
      const passed = reqs.filter((r) => r.approval === "auto").map((r) => ACCOUNTS[r.account].label);
      console.log(`  ${reqs.length} custody requests, ${passed.length} gated ones passed by the setup (${[...new Set(passed)].join(", ")}) ✓`);
      const have = await classic.xlmBalances(ACCOUNT_NAMES.map(addr));
      for (const n of ACCOUNT_NAMES) assert(have.get(addr(n)) != null, `${n} is not on the ledger`);
      console.log("  all six accounts on the ledger ✓");
    }

    const flags = await classic.issuerFlags(issuer);
    assert(
      !!flags && flags.authRequired && flags.authRevocable && flags.authClawbackEnabled && !flags.authImmutable,
      `issuer flags ${show(flags)}`,
    );
    assert(!!space.view().record.assetSince, "the asset's history start was not recorded");
    console.log("  auth_required, auth_revocable, auth_clawback_enabled set ✓");

    {
      const onboard = space.operations.view().log.find((o) => o.title === "Onboard Client A")!;
      const sigs = onboard.steps.find((s) => s.key === "signed")?.signatures?.map((g) => ACCOUNTS[g.account].label);
      console.log(`  onboarding: one transaction signed by ${sigs?.join(", ")}`);
    }
    const label = new Map(ACCOUNT_NAMES.map((n) => [addr(n), ACCOUNTS[n].label]));
    const who = (a?: string) =>
      a ? (label.get(a) ?? (a === space.token.contracts?.token ? "Token" : a.slice(0, 6))) : "—";
    for (const n of ACCOUNT_NAMES) console.log(`  ${ACCOUNTS[n].label.padEnd(10)} ${addr(n)}`);
    {
      await space.asset.refresh();
      for (const n of HOLDERS) {
        const tl = space.view().asset.trustlines[n];
        assert(!!tl && tl.authorized && tl.clawbackEnabled, `${n} trustline ${show(tl)}`);
      }
      const rec = space.view().record;
      assert(capOf(rec, "clientA") === u(1000) && capOf(rec, "clientB") === u(1000), `caps ${show(rec.caps)}`);
      assert(capOf(rec, "treasury") === null, "Treasury has a cap");
      console.log("  three trustlines authorized, clawback enabled on each; client caps 1,000 ✓");
    }

    const sac = { id: space.view().record.contracts.sac! };
    assert(sac.id === space.asset.sacId, "SAC id");
    console.log(`  SAC ${sac.id}`);

    {
      const deploy = space.operations.view().log.find((o) => o.title === "Deploy the confidential token")!;
      const st = deploy.steps.find((x) => x.key === "confirmed")!;
      assert(st.status === "done" && !!st.tx?.hash, `deploy step ${show(st)}`);
      console.log(`  token deploy: one transaction ${st.tx!.hash} · ledger ${st.tx!.ledger}`);
    }
    const contracts = space.token.contracts!;
    assert(!!contracts && !space.view().record.deploying, "deploy not recorded");
    console.log(`  registry ${contracts.auditorRegistry}`);
    console.log(`  allowlist ${contracts.allowlist}`);
    console.log(`  token ${contracts.token} (ledger ${contracts.deployLedger})`);
    const client = space.token.client();
    const cfg = await readPermissionedConfig(client, contracts.token);
    assert(cfg?.auditorId === 0 && cfg.approver === addr("compliance"), `permissioned config ${show(cfg)}`);
    console.log("  designated auditor 0, approver Compliance ✓");
    for (const role of [TOKEN_ROLES.freezer, TOKEN_ROLES.clawback, TOKEN_ROLES.configManager]) {
      assert(await hasRole(client, contracts.token, issuer, role), `Issuer lacks ${role}`);
    }
    assert(
      (await client.simulate(space.asset.sacId!, "authorized", [new Address(contracts.token).toScVal()])).b(),
      "the SAC does not authorize the token",
    );
    console.log("  Issuer holds freezer, clawback, config_manager; the SAC authorizes the token ✓");
    {
      await space.token.refresh();
      const st = space.view().token.holders;
      for (const n of HOLDERS) assert(!!st[n]?.allowed, `${n} not allowed ${show(st[n])}`);
      assert(!!st.treasury?.registered && !st.clientA?.registered && !st.clientB?.registered, `registered ${show(st)}`);
      console.log("  three holders allowed, Treasury alone registered ✓");
    }

    // The rest of the run approves on its own.
    custody.setAutoApprove(true);

    // -- classic -------------------------------------------------------------
    await step("classic: mint 10,000 to Treasury", () => space.asset.mint(u(10_000)));
    await step("classic: Treasury pays Client A 300", () => space.asset.pay("treasury", "clientA", u(300)));
    const classicBalance = async (a: string) => (await classic.trustline(a, asset))?.balance ?? 0n;
    assert((await classicBalance(addr("clientA"))) === u(300), "client A classic balance");
    console.log("  Treasury 9,700, Client A 300 ✓");

    // -- holders ----------------------------------------------------------------
    const treasury = space.token.holder("treasury");
    const clientA = space.token.holder("clientA");
    const compliance = space.token.compliance();
    /** The last operation's step `key`. */
    const lastStep = (key: string) => space.operations.view().log[0]!.steps.find((x) => x.key === key)!;
    let decisions = 0;

    for (const n of ["clientA", "clientB"] as const) {
      await step(`confidential: register ${ACCOUNTS[n].label}`, () => space.token.register(n));
      console.log(`  ${space.operations.view().log[0]!.title}: ${lastStep("proof").detail}`);
    }
    await space.token.refresh();
    for (const n of HOLDERS) {
      const st = space.view().token.holders[n];
      assert(!!st && st.allowed && st.registered && !st.frozen, `${n} status ${show(st)}`);
    }
    console.log("  three holders allowed and registered ✓");

    await step("confidential: Treasury deposits 5,000", () => space.token.deposit("treasury", u(5000)));
    {
      const c = lastStep("compliance");
      decisions++;
      assert(c.approval?.outcome === "by-rule", `deposit approval ${show(c.approval)}`);
      console.log(`  compliance: ${c.title} (${c.approval.outcome})`);
    }
    await step("confidential: Treasury merges", () => space.token.merge("treasury"));
    {
      const b = await treasury.balances();
      assert(b.spendable === u(5000), `treasury spendable ${fmt(b.spendable)}`);
      assert(space.view().token.pool === u(5000), `pool ${show(space.view().token.pool)}`);
      console.log("  Treasury spendable 5,000; pool 5,000 ✓");
    }

    // -- approvals ----------------------------------------------------------------
    await step("confidential: Treasury → Client A 500 (passes the cap)", () =>
      space.token.transfer("treasury", "clientA", u(500)),
    );
    {
      decisions++;
      console.log(`  compliance: ${lastStep("compliance").title}`);
      console.log(`  after: ${lastStep("after").title}`);
      assert(lastStep("after").title === "Client A now 800 of 1,000", `after step ${lastStep("after").title}`);
      const b = await clientA.balances();
      assert(b.receiving === u(500), `client A receiving ${fmt(b.receiving)}`);
      console.log("  Client A received 500; Compliance sees 800 of 1,000 ✓");
    }

    {
      const before = (await treasury.balances()).spendable;
      let refused: ComplianceRefusedError | null = null;
      try {
        await step("confidential: Treasury → Client A 450 (over the cap)", () =>
          space.token.transfer("treasury", "clientA", u(450)),
        );
      } catch (e) {
        if (!(e instanceof ComplianceRefusedError)) throw e;
        refused = e;
      }
      decisions++;
      assert(refused !== null, "the 450 transfer was not refused");
      assert(refused.decision.amount === u(450), "refused amount");
      const op = space.operations.view().log[0]!;
      assert(op.status === "rejected" && lastStep("compliance").status === "failed", `refused op ${op.status}`);
      console.log(`  ${lastStep("compliance").title}: ${lastStep("compliance").error}`);
      const after = (await treasury.balances()).spendable;
      const a = await clientA.balances();
      assert(after === before && a.receiving === u(500), "something moved after a refusal");
      console.log("  refused, nothing submitted: Treasury and Client A unchanged ✓");
    }

    // -- withdraw ------------------------------------------------------------------
    await step("confidential: Client A merges", () => space.token.merge("clientA"));
    await step("confidential: Client A withdraws 100", () => space.token.withdraw("clientA", u(100)));
    {
      const b = await clientA.balances();
      assert(b.spendable === u(400), `client A spendable ${fmt(b.spendable)}`);
      assert((await classicBalance(addr("clientA"))) === u(400), "client A classic after withdraw");
      console.log("  Client A: 400 confidential, 400 classic ✓");
    }

    // -- clawback ------------------------------------------------------------------
    {
      let msg = "";
      await space.token.clawback("clientA", u(10)).catch((e: Error) => (msg = e.message));
      assert(msg.startsWith("freeze Client A in the token first"), `clawback while not frozen: ${msg || "ran"}`);
      console.log("  a clawback while Client A is not frozen in the token stops at the request ✓");
    }
    await step("confidential: Issuer freezes Client A", () => space.token.setFrozen("clientA", true));
    assert(await isFrozen(client, contracts.token, addr("clientA")), "client A not frozen");
    {
      let refused: ComplianceRefusedError | null = null;
      await step("confidential: Issuer claws back 1,000 from Client A (more than it holds)", () =>
        space.token.clawback("clientA", u(1000)),
      ).catch((e) => {
        if (!(e instanceof ComplianceRefusedError)) throw e;
        refused = e;
      });
      decisions++;
      assert(refused !== null, "the 1,000 clawback was not refused");
      const op = space.operations.view().log[0]!;
      assert(op.status === "rejected" && lastStep("decision").status === "failed", `refused clawback ${op.status}`);
      // Steps a failed operation never reached stay pending.
      assert(lastStep("proof").status === "pending" && lastStep("signed").status === "pending", "a refused clawback went on");
      console.log(`  ${lastStep("decision").title}: ${lastStep("decision").error}`);
    }
    const poolBefore = await sacBalance(client, sac.id, contracts.token);
    await step("confidential: Issuer claws back 150 from Client A", () => space.token.clawback("clientA", u(150)));
    {
      decisions++;
      const d = lastStep("decision");
      assert(d.status === "done" && d.approval?.outcome === "auto", `clawback decision ${show(d)}`);
      console.log(`  compliance: ${d.title}`);
      console.log(`  ${lastStep("proof").title}: ${lastStep("proof").detail}`);
      assert(!!lastStep("confirmed").tx, "clawback not confirmed");
      assert(lastStep("after").title === "Client A now 650 of 1,000", `after step ${lastStep("after").title}`);
      const poolAfter = await sacBalance(client, sac.id, contracts.token);
      assert(poolBefore - poolAfter === u(150), `pool moved ${fmt(poolBefore - poolAfter)}`);
      await compliance.sync();
      const h = await compliance.holding(addr("clientA"));
      assert(h.spendable === u(250) && h.receiving === 0n, `compliance sees ${h.spendable}/${h.receiving}`);
      const b = await clientA.balances();
      assert(b.spendable === u(250), `client A spendable ${fmt(b.spendable)}`);
      console.log("  pool −150 (burned at the Issuer), Client A 250 in both views, 650 of 1,000 in total ✓");
    }
    await step("confidential: Issuer unfreezes Client A", () => space.token.setFrozen("clientA", false));

    // -- Compliance's view --------------------------------------------------------------
    console.log("\n[compliance: the token's events, decrypted]");
    await space.token.refresh();
    {
      const cs = space.view().token.compliance;
      assert(!cs.error && !cs.feed.error, `compliance sync: ${cs.error ?? cs.feed.error}`);
      for (const l of cs.feed.lines) {
        const parties = [l.account, l.from, l.to].filter(Boolean).map((a) => who(a)).join(" → ");
        const amount = l.amount === undefined ? "" : l.amount === null ? "?" : `${fmt(l.amount)}${l.public ? " (public)" : ""}`;
        const after = l.senderBalance !== undefined ? ` · sender left with ${fmt(l.senderBalance)}` : "";
        console.log(`  ${String(l.ledger).padStart(8)} ${l.type.padEnd(10)} ${parties.padEnd(26)} ${amount}${after}`);
      }
      const of = (type: string, pred: (l: (typeof cs.feed.lines)[number]) => boolean = () => true) =>
        cs.feed.lines.filter((l) => l.type === type && pred(l));
      assert(of("register").length === 3, "three registrations");
      assert(of("deposit", (l) => l.amount === u(5000) && !!l.public).length === 1, "the 5,000 deposit");
      assert(
        of("transfer", (l) => l.from === addr("treasury") && l.to === addr("clientA") && l.amount === u(500) && !l.public)
          .length === 1,
        "the 500 transfer, decrypted",
      );
      assert(of("withdraw", (l) => l.amount === u(100) && l.senderBalance === u(400)).length === 1, "the withdrawal and its checkpoint");
      assert(of("clawback", (l) => l.amount === u(150) && l.destination === issuer).length === 1, "the clawback");
      assert(of("frozen").length === 1 && of("unfrozen").length === 1, "freeze and unfreeze");
      const a = cs.audited.clientA;
      assert(!!a && a.spendable === u(250) && a.receiving === 0n, `audited client A ${show(a)}`);
      const standing = capStanding(u(400), a, capOf(space.view().record, "clientA"));
      assert(standing.total === u(650) && !standing.over, `client A standing ${show(standing)}`);
      console.log("  every operation in the feed, the transfer's 500 decrypted; Client A 400 + 250 = 650 of 1,000 ✓");
    }

    // -- the two freezes, classic clawback ----------------------------------------------
    await step("classic: Issuer freezes Client A's trustline", () => space.asset.setAuthorized("clientA", false));
    {
      let code: number | null = null;
      try {
        await space.token.withdraw("clientA", u(10));
      } catch (e) {
        code = parseContractErrorCode(String((e as Error).message));
        if (code === null) throw e;
      }
      assert(code !== null, "a classic freeze did not stop a confidential withdraw");
      console.log(`  the classic freeze stops Client A in the token too (contract error ${code}) ✓`);
    }
    await step("classic: Issuer claws back 50 from Client A", () => space.asset.clawback("clientA", u(50)));
    assert((await classicBalance(addr("clientA"))) === u(350), "client A classic after clawback");
    await step("classic: Issuer unfreezes Client A's trustline", () => space.asset.setAuthorized("clientA", true));
    console.log("  Client A classic 350 ✓");

    // -- the feed ----------------------------------------------------------------------
    console.log("\n[feed: the SAC's events, as Compliance reads them]");
    await space.asset.syncFeed();
    const { events } = space.view().asset.feed;
    const lines = events.map((ev) => ({ ev, line: describeFeedEvent(ev, who, contracts.token) }));
    for (const { ev, line } of lines) {
      console.log(
        `  ${String(ev.ledger).padStart(8)} ${line.kind.padEnd(22)} ${line.parties.padEnd(30)} ${
          line.amount !== undefined ? fmt(line.amount) : ""
        }`,
      );
    }
    const kinds = new Set(lines.map((l) => l.line.kind));
    for (const k of ["Authorized", "Mint", "Transfer", "Deposit", "Withdrawal", "Clawback in the token", "Frozen", "Clawback"]) {
      assert(kinds.has(k), `no ${k} in the feed`);
    }
    console.log("  flags to clawback, both crossings and the token's clawback all in the feed ✓");

    // -- report ----------------------------------------------------------------------
    console.log("\n[XLM per step, by account]");
    for (const c of costs) {
      const parts = Object.entries(c.delta).map(([n, d]) => `${ACCOUNTS[n as AccountName].label} ${fmt(d!)}`);
      console.log(`  ${c.step.padEnd(56)} ${c.seconds.toFixed(1).padStart(6)} s   ${parts.join(", ")}`);
    }
    console.log("\n[proving, Node]");
    for (const p of proving) console.log(`  ${p.circuit.padEnd(9)} ${p.seconds.toFixed(1)} s`);
    console.log("\n[final XLM]");
    const end = await xlm();
    for (const n of ACCOUNT_NAMES) console.log(`  ${ACCOUNTS[n].label.padEnd(10)} ${fmt(end[n] ?? 0n)}`);

    console.log(`\n✅ institution e2e complete (${decisions} Compliance decisions).`);
  } finally {
    await Promise.all([...provers.values()].map((p) => p.destroy()));
  }
}

async function sacBalance(client: ChainClient, sac: string, id: string): Promise<bigint> {
  return BigInt(scValToNative(await client.simulate(sac, "balance", [new Address(id).toScVal()])) as bigint);
}

function assert(cond: boolean, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

/** JSON with bigints as strings, for assertion messages. */
function show(x: unknown): string {
  return JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
}

main().catch((e) => {
  console.error("\n❌", e);
  if (costs.length) {
    console.error("\nsteps done:");
    for (const c of costs) console.error(`  ${c.step}`);
  }
  process.exit(1);
});
