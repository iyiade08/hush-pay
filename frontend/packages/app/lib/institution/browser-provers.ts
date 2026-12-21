/**
 * Provers for the space's circuits in the browser: the SDK's bundled circuit
 * artifacts, proved by bb.js loaded as native ESM from /vendor/bb (never
 * bundled; see bb-loader.ts). Kept apart from the other institution modules,
 * which Node scripts import: this one pulls in the bb.js loader.
 *
 * One prover per circuit for the page's lifetime: each holds a bb.js worker,
 * and the first proof of a circuit pays for loading it.
 */

import { proverFromArtifact, type CircuitProver } from "stellar-confidential-token-sdk";
import clawbackCircuit from "stellar-confidential-token-sdk/circuits/clawback.json";
import registerCircuit from "stellar-confidential-token-sdk/circuits/register.json";
import transferCircuit from "stellar-confidential-token-sdk/circuits/transfer.json";
import withdrawCircuit from "stellar-confidential-token-sdk/circuits/withdraw.json";

import { ensureBrowserBackend } from "../bb-loader";
import type { ProverFor, SpaceCircuit } from "./holder";

const CIRCUITS: Record<SpaceCircuit, { bytecode: string } & Record<string, unknown>> = {
  register: registerCircuit as never,
  transfer: transferCircuit as never,
  withdraw: withdrawCircuit as never,
  clawback: clawbackCircuit as never,
};

const provers = new Map<SpaceCircuit, CircuitProver>();

/** The page's provers. The token's circuits prove in the non-ZK flavour the on-chain verifier takes. */
export function browserProvers(): ProverFor {
  ensureBrowserBackend();
  return (name) => {
    let p = provers.get(name);
    if (!p) {
      p = proverFromArtifact(CIRCUITS[name], { zk: false });
      provers.set(name, p);
    }
    return p;
  };
}
