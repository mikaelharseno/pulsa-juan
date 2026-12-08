import { create } from 'zustand';

import { AdminRoleName, AdminSession, getSession, setSession } from '../api';

interface SessionState {
  session: AdminSession | null;
  signIn: (s: AdminSession) => void;
  signOut: () => void;
  /** Replace the stored admin (name, roles) with what GET /me returned, keeping the token. */
  setAdmin: (admin: AdminSession['admin']) => void;
}

export const useSession = create<SessionState>((set, get) => ({
  session: getSession(),
  signIn: (s) => {
    setSession(s);
    set({ session: s });
  },
  signOut: () => {
    setSession(null);
    set({ session: null });
  },
  setAdmin: (admin) => {
    const current = get().session;
    if (!current) return;
    const next = { ...current, admin };
    setSession(next);
    set({ session: next });
  },
}));

/** True when ``roles`` (the signed-in admin's) include SUPERADMIN or any of ``allowed``; no ``allowed`` means SUPERADMIN only. */
export function rolesAllow(roles: AdminRoleName[] | undefined, allowed: readonly AdminRoleName[]) {
  const mine = roles ?? [];
  return mine.includes('SUPERADMIN') || allowed.some((r) => mine.includes(r));
}

/** True when the signed-in admin holds SUPERADMIN or one of ``allowed``, the same rule as the API's allow(). */
export function useCan(...allowed: AdminRoleName[]) {
  const roles = useSession((s) => s.session?.admin.roles);
  return rolesAllow(roles, allowed);
}
