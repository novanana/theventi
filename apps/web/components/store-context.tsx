"use client";

import { createContext, useContext, type ReactNode } from "react";
import { can, type Action, type Store, type StoreMember } from "@theventi/shared";

interface StoreCtx {
  store: Store;
  me: StoreMember;
  can: (action: Action) => boolean;
}

const Ctx = createContext<StoreCtx | null>(null);

export function StoreProvider({ store, me, children }: { store: Store; me: StoreMember; children: ReactNode }) {
  return <Ctx.Provider value={{ store, me, can: (a) => can(me.role, a) }}>{children}</Ctx.Provider>;
}

export function useStore(): StoreCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error("useStore는 StoreProvider 안에서 사용해야 합니다");
  return v;
}
