/**
 * Scripted operations that sign and send nothing: the confidential transfer
 * and the self-deposit of the plan's primer, walked through the tracker with
 * pauses where proving and the ledger would take time. Their approval steps
 * wait for Approve like real ones (auto-approve passes them).
 *
 * For checking the tracker's shapes before the operations they stand for
 * exist; offered in development builds only.
 */

import type { Operations } from "./operations";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const SAMPLES = {
  transfer: "Treasury → Client A · transfer 500",
  deposit: "Client A · deposit 200",
} as const;

export type SampleName = keyof typeof SAMPLES;

export function runSample(ops: Operations, name: SampleName): Promise<void> {
  return name === "transfer" ? sampleTransfer(ops) : sampleDeposit(ops);
}

/** Treasury pays Client A 500 confidentially; A holds 300 classic, its cap is 1,000. */
function sampleTransfer(ops: Operations): Promise<void> {
  return ops.run(
    {
      title: SAMPLES.transfer,
      layer: "confidential",
      initiator: "treasury",
      simulated: true,
      steps: [
        { key: "request", lane: "initiator", label: "Request", title: "Transfer 500 to Client A" },
        {
          key: "proof",
          lane: "initiator",
          label: "Proof",
          title: "State checked, proof built",
          detail: "transfer circuit · sk from custody",
        },
        { key: "approval", lane: "custody", label: "Treasury · Custody approval", title: "Signature request · Treasury" },
        {
          key: "compliance",
          lane: "compliance",
          label: "Compliance",
          title: "Decrypted 500 · 300 + 0 + 0 + 500 = 800 ≤ 1,000",
          detail: "Client A: classic + spendable + received + this transfer, against its cap",
        },
        { key: "signed", lane: "custody", label: "Signed", detail: "authorization (Compliance), transaction (Treasury)" },
        {
          key: "confirmed",
          lane: "stellar",
          label: "Confirmed",
          title: "Confirmed · amount hidden",
          detail: "the event shows Treasury → Client A and two ciphertexts",
        },
        { key: "after", lane: "compliance", label: "Recorded", title: "Client A now 800 of 1,000" },
      ],
    },
    async (op) => {
      await sleep(600);
      op.at("proof");
      await sleep(1400);
      await op.decision("approval");
      await sleep(400);
      await op.decision("compliance");
      op.at("signed");
      await sleep(500);
      op.at("confirmed");
      await sleep(2500);
      op.done("confirmed");
      op.at("after");
      await sleep(600);
    },
  );
}

/** Client A moves 200 of its classic balance into the token. */
function sampleDeposit(ops: Operations): Promise<void> {
  return ops.run(
    {
      title: SAMPLES.deposit,
      layer: "confidential",
      crossing: "in",
      initiator: "clientA",
      simulated: true,
      steps: [
        {
          key: "request",
          lane: "initiator",
          label: "Request",
          title: "Deposit 200 into the token",
          detail: "from Client A's trustline into its own receiving balance",
          layer: "classic",
        },
        { key: "approval", lane: "custody", label: "Client A · Custody approval", title: "Signature request · Client A" },
        {
          key: "compliance",
          lane: "compliance",
          label: "Compliance",
          title: "Self-deposit of 200: total unchanged",
        },
        { key: "signed", lane: "custody", label: "Signed", detail: "authorization (Compliance), transaction (Client A)" },
        {
          key: "confirmed",
          lane: "stellar",
          label: "Confirmed",
          title: "Confirmed · 200 moved into the token",
          detail: "a deposit's amount is public",
        },
      ],
    },
    async (op) => {
      await sleep(600);
      op.at("approval");
      op.done("approval", { approval: { outcome: "not-required" } });
      await sleep(400);
      await op.decision("compliance", { byRule: true });
      op.at("signed");
      await sleep(500);
      op.at("confirmed");
      await sleep(2500);
    },
  );
}
