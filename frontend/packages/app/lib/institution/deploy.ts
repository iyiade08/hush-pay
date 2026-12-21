/**
 * The Issuer's "Deploy the confidential token": one call to the factory's
 * `deploy_permissioned_token`, one transaction from the Issuer's account,
 * which authorizes every step inside it as the transaction's source. The
 * factory, in that call:
 *
 *   1. Deploys the space's auditor registry (admin = manager = Issuer) and
 *      registers Compliance's audit public key under id 0. The token's
 *      constructor requires the designated auditor id to resolve already.
 *   2. Deploys the allowlist policy (admin = manager = Issuer).
 *   3. Deploys the permissioned token: admin Issuer, underlying the asset's
 *      SAC, the demo's shared verifier, the space's registry,
 *      `ComplianceConfig { policy: allowlist, sac_passthrough: true }`,
 *      designated auditor 0, approver Compliance.
 *   4. Grants the Issuer `freezer`, `clawback` and `config_manager`: the
 *      constructor grants no role.
 *   5. Calls `set_authorized(token, true)` on the SAC. The asset requires
 *      authorization, and a contract with no balance entry counts as
 *      unauthorized, so without this the first deposit into the token fails.
 *
 * The three addresses are known before the call
 * (`predict_permissioned_addresses`), and the space records them with the
 * ledger it started from before submitting. A run whose transaction landed
 * but never reported back finds its token on the ledger and keeps it.
 */

import { Address, Operation, scValToNative, xdr } from "@stellar/stellar-sdk";
import { ChainClient, optionAddr, pointToBytes, type Point } from "stellar-confidential-token-sdk";

import type { Classic, HostSubmitted, Network } from "./classic";
import type { SigningSession } from "./custody";
import { INSTITUTION_FACTORY, SHARED_VERIFIER } from "./network";

export interface ConfidentialContracts {
  auditorRegistry: string;
  allowlist: string;
  token: string;
  /** The ledger the token was created in, or one before it: where event replays start. */
  deployLedger: number;
}

/** The custody request's items: what the one transaction does. */
export const DEPLOY_ITEMS = [
  "Deploy the auditor registry and register Compliance's audit key (id 0)",
  "Deploy the allowlist policy",
  "Deploy the permissioned token (approver Compliance)",
  "Grant the Issuer freezer, clawback and config_manager",
  "Authorize the token to hold the asset (SAC set_authorized)",
] as const;

/** One deployment per Issuer, so the factory's salt stays 0. */
const SALT = 0;

/** A {@link ChainClient} for the space's token, wired to its registry and the shared verifier. */
export function confidentialClient(
  net: Network,
  c: Pick<ConfidentialContracts, "token" | "auditorRegistry">,
): ChainClient {
  return new ChainClient({
    rpcUrl: net.rpcUrl,
    networkPassphrase: net.passphrase,
    contracts: { token: c.token, verifier: SHARED_VERIFIER, auditor: c.auditorRegistry },
  });
}

export interface DeployParams {
  ledger: Classic;
  /** The Issuer's approved custody session. */
  session: SigningSession;
  /** The asset's SAC (deployed beforehand, from the classic side). */
  sac: string;
  /** Compliance's account: the token's approver. */
  approver: string;
  /** Compliance's `K_aud`. */
  auditPublicKey: Point;
  /** What an earlier run recorded before it submitted. */
  done?: Partial<ConfidentialContracts>;
  /** Called with the addresses and start ledger, before the transaction is sent. */
  onPending?: (p: ConfidentialContracts) => void;
}

/** The deployment, and its transaction; `null` when an earlier run's had landed. */
export interface Deployed {
  contracts: ConfidentialContracts;
  sent: HostSubmitted | null;
}

const addr = (a: string) => new Address(a).toScVal();

export async function deployConfidentialToken(p: DeployParams): Promise<Deployed> {
  const { ledger, session } = p;
  const issuer = session.address;
  const client = confidentialClient(ledger.net, { token: "", auditorRegistry: "" });

  const predicted = scValToNative(
    await client.simulate(INSTITUTION_FACTORY, "predict_permissioned_addresses", [
      addr(issuer),
      addr(p.sac),
      addr(SHARED_VERIFIER),
      optionAddr(p.approver),
      xdr.ScVal.scvU32(SALT),
    ]),
  ) as [string, string, string];
  const [auditorRegistry, allowlist, token] = predicted;

  if (await ledger.contractExists(token)) {
    const since = p.done?.token === token ? p.done.deployLedger : undefined;
    if (since === undefined) throw new Error(`the token ${token} exists, but this space did not record deploying it`);
    return { contracts: { auditorRegistry, allowlist, token, deployLedger: since }, sent: null };
  }

  // Recorded first: if the page goes away before the result comes back, the
  // next run finds the token and starts its replays from here.
  const pending = { auditorRegistry, allowlist, token, deployLedger: await client.latestLedger() };
  p.onPending?.(pending);

  const sent = await ledger.invokeHost(
    session,
    Operation.invokeContractFunction({
      contract: INSTITUTION_FACTORY,
      function: "deploy_permissioned_token",
      args: [
        addr(issuer),
        addr(p.sac),
        addr(SHARED_VERIFIER),
        xdr.ScVal.scvBytes(Buffer.from(pointToBytes(p.auditPublicKey))),
        optionAddr(p.approver),
        xdr.ScVal.scvU32(SALT),
      ],
    }),
  );
  const got = sent.returnValue ? (scValToNative(sent.returnValue) as string[]) : [];
  if (got.join() !== predicted.join()) {
    throw new Error(`the factory returned ${got.join(", ") || "nothing"}, not the predicted ${predicted.join(", ")}`);
  }
  return { contracts: { ...pending, deployLedger: sent.ledger }, sent };
}
