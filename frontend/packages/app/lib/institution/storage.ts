/**
 * The key-value storage the institution modules persist through. In the
 * browser it is `localStorage`; a Node script passes {@link MemoryKV} or its
 * own file-backed implementation. Nothing here imports React or touches
 * `window` at import time, so the same modules run headless.
 */

export interface KV {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  /** Every key currently stored, for clearing a namespace. */
  keys(): string[];
}

export class MemoryKV implements KV {
  #m = new Map<string, string>();
  getItem(key: string): string | null {
    return this.#m.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.#m.set(key, value);
  }
  removeItem(key: string): void {
    this.#m.delete(key);
  }
  keys(): string[] {
    return [...this.#m.keys()];
  }
}

/** `localStorage` as a {@link KV}. Call only in the browser. */
export function browserKV(): KV {
  const ls = window.localStorage;
  return {
    getItem: (k) => ls.getItem(k),
    setItem: (k, v) => ls.setItem(k, v),
    removeItem: (k) => ls.removeItem(k),
    keys: () => Array.from({ length: ls.length }, (_, i) => ls.key(i)).filter((k): k is string => k !== null),
  };
}

/** Root of every key the institution space writes. */
export const ROOT = "ctd-inst";

/** The namespace of one space: `ctd-inst:<id>:`. */
export function spacePrefix(spaceId: string): string {
  return `${ROOT}:${spaceId}:`;
}

export function readJson<T>(kv: KV, key: string): T | null {
  const raw = kv.getItem(key);
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function writeJson(kv: KV, key: string, value: unknown): void {
  kv.setItem(key, JSON.stringify(value));
}

/** Remove every key under `prefix`. */
export function clearPrefix(kv: KV, prefix: string): void {
  for (const k of kv.keys()) if (k.startsWith(prefix)) kv.removeItem(k);
}
