/**
 * Deployments the app can serve.
 *
 * The app always knows the built-in {@link DEFAULT_DEPLOYMENT} (the canonical
 * vanilla token from deployments/testnet.json). In "advanced mode" the user
 * deploys their own confidential token via the shared factory and the app
 * serves that deployment instead — see lib/active-deployment.tsx, which tracks
 * which one is active and persists the advanced one in localStorage.
 *
 * The verifier and auditor are CONSTANT across deployments (a factory-deployed
 * token is wired to the same registries), so the auditor key fields below are
 * shared by every deployment.
 *
 * Demo-only auditor key material is supplied through the local
 * NEXT_PUBLIC_AUDITOR_SECRET_HEX environment variable. Because the auditor
 * runs in the browser, any configured value is public to site visitors.
 */
import { Networks } from "@stellar/stellar-sdk";

/**
 * The contracts' protocol release. A saved deployment from another release
 * can't decode this release's events, or this one's its, so it is dropped on
 * load (lib/active-deployment.tsx).
 */
export const PROTOCOL = "stellar-confidential 0.9.0-rc.1";

/** Which confidential-token configuration a deployment uses. */
export type CtKind = "vanilla" | "compliance" | "allowlist" | "blocklist";

export interface DeploymentContracts {
  token: string;
  verifier: string;
  auditor: string;
  underlying: string;
  /**
   * Shared token factory the advanced-mode wizard invokes. Empty until
   * `scripts/deploy.ts` has provisioned it and its id is pasted in below.
   */
  factory: string;
  /** Policy contract — present only for `allowlist` / `blocklist` kinds. */
  policy?: string;
}

export interface Deployment {
  /** Stable id; `"default"` for the built-in deployment, `"advanced"` otherwise. */
  id: string;
  /** Short human label shown in the deployment selector. */
  label: string;
  kind: CtKind;
  /** {@link PROTOCOL} at the time the deployment was created. */
  protocol: string;
  rpcUrl: string;
  networkPassphrase: string;
  /**
   * Goldsky indexer base URL (full-history event source). Read at build time
   * from NEXT_PUBLIC_INDEXER_URL; constant across deployments.
   */
  indexerUrl?: string;
  /** Ledger the token was deployed at — the first-sync start point. */
  deployedAtLedger: number;
  /** Every account in this demo registers under this auditor id. */
  auditorId: number;
  /** Testnet demo auditor key; public to visitors when configured. */
  auditorSecretHex: string;
  contracts: DeploymentContracts;
  /**
   * The token's access-control admin (G-address), who grants the freezer,
   * config_manager and clawback roles. Set for compliant deployments created in
   * advanced mode (the deployer becomes the admin). Absent for vanilla (no
   * admin) and for the built-in default.
   */
  admin?: string;
}

const INDEXER_URL = process.env.NEXT_PUBLIC_INDEXER_URL || undefined;
const DEMO_AUDITOR_SECRET = process.env.NEXT_PUBLIC_AUDITOR_SECRET_HEX || "";

export const DEFAULT_DEPLOYMENT: Deployment = {
  id: "default",
  label: "HushPay Confidential USDC",
  kind: "vanilla",
  protocol: PROTOCOL,
  rpcUrl: "https://soroban-testnet.stellar.org",
  networkPassphrase: Networks.TESTNET,
  indexerUrl: INDEXER_URL,
  deployedAtLedger: 6298635,
  auditorId: 0,
  auditorSecretHex: DEMO_AUDITOR_SECRET,
  contracts: {
    token: "CDWFJYLWV634MSYXZAIYNOU2VKGJYPLVZIM7DB5B7K66ECB74LYXHCQL",
    verifier: "CCKP6V2F4JAGQKWI6MR6VMD5Q724ZQR54XIF4PVDRQAYMQQ2F34TB2EF",
    auditor: "CA6MTNOC3NGLNYILFKTXLCRJACBENEMO2FF6BYRALJOYIVKV45IWWJYK",
    underlying: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
    // ⚠️ Paste the factory id printed by `scripts/deploy.ts` here. Advanced
    // mode is disabled in the UI until this is set.
    factory: "CA5QG4SQBYJGQBMRW663KSUETJ2X7ZAI7HOJZWOV4GB2DG4RYOI2GH3T",
  },
};

/** The XLM Stellar Asset Contract — the default underlying for advanced mode. */
export const XLM_SAC =
  "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

/** Human label for a CT kind (used across the advanced wizard + admin UI). */
export function kindLabel(kind: CtKind): string {
  switch (kind) {
    case "vanilla":
      return "Default Confidential Token";
    case "compliance":
      return "Confidential Token with compliance (freeze only)";
    case "allowlist":
      return "Confidential Token with compliance + allowlist policy";
    case "blocklist":
      return "Confidential Token with compliance + blocklist policy";
  }
}

/**
 * Whether a deployment exposes the Token Admin dashboard. True for compliant
 * kinds (role-gated compliance management) and also for a vanilla token
 * deployed in advanced mode — it has no admin or compliance to manage, but the
 * dashboard is the only place to redeploy, so it must stay reachable. The
 * built-in default is excluded either way: nothing to manage, nothing to
 * redeploy.
 */
export function hasAdminDashboard(deployment: Pick<Deployment, "id">): boolean {
  return deployment.id !== "default";
}
