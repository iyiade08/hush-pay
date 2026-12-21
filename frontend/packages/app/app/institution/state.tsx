"use client";

/**
 * React bindings for the institution space: the space and its custody are
 * plain objects with `subscribe`/`view` (lib/institution), read here through
 * `useSyncExternalStore`, and the page's own state (active role, drawer)
 * shared through one context.
 */

import { createContext, useContext, useSyncExternalStore } from "react";
import type { AccountName, CustodyView, RoleKeys } from "@/lib/institution/custody";
import type { OperationsView } from "@/lib/institution/operations";
import type { Space, SpaceView } from "@/lib/institution/space";

export interface InstitutionCtx {
  space: Space;
  role: AccountName;
  setRole: (r: AccountName) => void;
  /** What custody handed the active role: address, and `sk` or the audit key where they apply. */
  keys: RoleKeys | null;
  openCustody: () => void;
  /** Forget the space (keys included) and go back to "Create space". */
  resetSpace: () => void;
}

const Ctx = createContext<InstitutionCtx | null>(null);

export const InstitutionProvider = Ctx.Provider;

export function useInstitution(): InstitutionCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("useInstitution outside the institution page");
  return c;
}

export function useSpaceView(space: Space): SpaceView {
  return useSyncExternalStore(space.subscribe, space.view, space.view);
}

export function useCustodyView(space: Space): CustodyView {
  const c = space.custody;
  return useSyncExternalStore(c.subscribe, c.view, c.view);
}

export function useOperationsView(space: Space): OperationsView {
  const o = space.operations;
  return useSyncExternalStore(o.subscribe, o.view, o.view);
}
