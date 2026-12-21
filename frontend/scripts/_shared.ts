/**
 * Shared helpers for the deploy / e2e scripts. Targets Stellar testnet via the
 * `stellar` CLI (for deploys + key storage) and the SDK (for invokes + crypto).
 */

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Networks } from "@stellar/stellar-sdk";

export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const NETWORK = "testnet";
export const RPC_URL = "https://soroban-testnet.stellar.org";
export const PASSPHRASE = Networks.TESTNET;
export const FRIENDBOT = "https://friendbot.stellar.org";
export const PROTOCOL = "stellar-confidential 0.9.0-rc.1";

/** Output of `pnpm build:contracts`, under the crates' own names. */
const wasm = (crate: string) => join(REPO_ROOT, "contracts/out", `confidential_${crate}_example.wasm`);
export const WASM = {
  verifier: wasm("verifier"),
  auditor: wasm("auditor"),
  compliantToken: wasm("compliant_token"),
  permissionedToken: wasm("permissioned_token"),
  allowlist: wasm("allowlist_policy"),
  vanillaToken: wasm("vanilla_token"),
  blocklist: wasm("blocklist_policy"),
  factory: wasm("factory"),
};

/**
 * The SDK package's `circuits/` directory: the token circuits' VKs and the
 * disclosure artifacts the app pins come from the same place.
 */
export const SDK_CIRCUITS_DIR = dirname(
  createRequire(import.meta.url).resolve("stellar-confidential-token-sdk/circuits/manifest.json"),
);
export const VKS_DIR = join(SDK_CIRCUITS_DIR, "vks");
export const DEPLOYMENTS = join(REPO_ROOT, "deployments", `${NETWORK}.json`);

export interface Deployment {
  network: string;
  rpcUrl: string;
  passphrase: string;
  /** The contracts' protocol release; the app drops saved state from another one. */
  protocol: string;
  deployedAtLedger: number;
  /** The deployer: verifier/auditor admin + manager. The default token has no admin. */
  admin: string;
  /** The default token's kind: a NoHooks token nobody can freeze or claw back. */
  kind: "vanilla";
  contracts: {
    token: string;
    verifier: string;
    auditor: string;
    underlying: string;
    // Shared factory for advanced mode, configured at construction with the
    // child wasm hashes below. The app invokes factory.deploy_* to create a
    // user-configured confidential token.
    factory: string;
    // The factory the institution space deploys its permissioned token
    // through (`deploy_permissioned_token`): the same as `factory` after a
    // full deploy, its own instance after `deploy.ts --institution`. Absent
    // from a deployment written before the factory had that kind.
    institutionFactory?: string;
  };
  /**
   * The wasms the factory deploys, uploaded once. The permissioned token and
   * the auditor registry are absent from a deployment written before
   * `deploy.ts --institution` existed.
   */
  wasmHashes: {
    compliantToken: string;
    allowlist: string;
    vanillaToken: string;
    blocklist: string;
    permissionedToken?: string;
    auditor?: string;
  };
  auditor: { id: number; secretHex: string; keyXHex: string; keyYHex: string };
  addrF: string;
}

/** Run the `stellar` CLI, returning trimmed stdout (throws on non-zero exit). */
export function stellar(args: string[]): string {
  return execFileSync("stellar", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** Like {@link stellar} but tolerates failure (e.g. "asset already deployed"). */
export function stellarSoft(args: string[]): { ok: boolean; out: string } {
  try {
    return { ok: true, out: stellar(args) };
  } catch (e) {
    const err = e as { stdout?: Buffer; stderr?: Buffer; message?: string };
    return { ok: false, out: (err.stdout?.toString() ?? "") + (err.stderr?.toString() ?? err.message ?? "") };
  }
}

/** Public key for a stored CLI identity. */
export function publicKey(name: string): string {
  return stellar(["keys", "public-key", name]);
}

/** Secret key for a stored CLI identity (testnet demo keys only). */
export function secret(name: string): string {
  return stellar(["keys", "show", name]);
}

/** Fund a G-address via friendbot (no-op if already funded). */
export async function friendbotFund(pubkey: string): Promise<void> {
  const res = await fetch(`${FRIENDBOT}/?addr=${encodeURIComponent(pubkey)}`);
  if (!res.ok && res.status !== 400) {
    throw new Error(`friendbot failed for ${pubkey}: ${res.status}`);
  }
}

export function loadDeployment(): Deployment {
  if (!existsSync(DEPLOYMENTS)) {
    throw new Error(`no deployment at ${DEPLOYMENTS}; run deploy first`);
  }
  return JSON.parse(readFileSync(DEPLOYMENTS, "utf8")) as Deployment;
}

export function saveDeployment(d: Deployment): void {
  mkdirSync(dirname(DEPLOYMENTS), { recursive: true });
  writeFileSync(DEPLOYMENTS, JSON.stringify(d, null, 2));
}

export function readVk(name: string): Uint8Array {
  return new Uint8Array(readFileSync(join(VKS_DIR, `${name}.vk.bin`)));
}
