/**
 * Text for step titles, request summaries and errors: short addresses, grouped
 * whole numbers, and amounts of the asset in units.
 */

import { stroopsToXlm } from "../format";

/** `GABC…WXYZ`. */
export function short(address: string): string {
  return `${address.slice(0, 4)}…${address.slice(-4)}`;
}

/** Thousands separators: `10000` → "10,000". */
export function grouped(n: bigint | string): string {
  return n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Stroops of the asset (7 decimals) as grouped units: `100000000000n` → "10,000". */
export function units(stroops: bigint): string {
  const [whole, frac] = stroopsToXlm(stroops).split(".");
  return `${grouped(whole)}${frac ? `.${frac}` : ""}`;
}
