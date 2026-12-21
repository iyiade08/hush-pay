/**
 * What the institution space deploys through and wires to on testnet.
 *
 * Each space's auditor registry, allowlist and permissioned token come from
 * one call to this factory's `deploy_permissioned_token` (the demo's
 * superset factory, `contracts/factory`). The factory pins the three wasms:
 * upstream `examples/confidential/{auditor,allowlist-policy,permissioned-token}`
 * at v0.9.0-rc.1. `pnpm deploy:institution` uploads them and deploys this
 * factory instance, and prints its id to paste here; the browser cannot
 * upload wasm. The verifier is the demo's shared one: it already holds every
 * circuit's verification key, `clawback` included.
 */

import { DEFAULT_DEPLOYMENT } from "../deployment";

/** The factory instance with the permissioned kind, deployed 2026-12-14. */
export const INSTITUTION_FACTORY = "CDRXBVMPYQPZYZTCHQ6SZ7HQGDA4ASNN7GE4WCL4HSZFWHUHZKT7BR2Y";

/** The shared verifier registry of the demo's deployment. */
export const SHARED_VERIFIER = DEFAULT_DEPLOYMENT.contracts.verifier;

/**
 * The id Compliance's audit key is registered under in the space's own
 * registry, and the token's designated auditor: every account binds to it.
 */
export const AUDITOR_ID = 0;

/** The SAC's decimals: amounts on both layers are in stroops of the asset. */
export const DECIMALS = 7;
export const UNIT = 10n ** BigInt(DECIMALS);
