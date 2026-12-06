import { create } from 'zustand';

import { setAuthDeniedHandler } from '../api/client';
import { AgentProfile, Session } from '../api/types';
import { getToken, setToken } from '../storage';

/** Google account that still has to verify a phone before it can register. */
export interface PendingGoogle {
  googleTicket: string;
  name: string;
  email: string;
}

interface AuthState {
  hydrated: boolean;
  token: string | null;
  agent: AgentProfile | null;
  pendingGoogle: PendingGoogle | null;
  /** Message the sign-in screen shows after the server signed this phone out (another phone signed in, account locked) */
  signedOutReason: string | null;
  setSignedOutReason: (v: string | null) => void;
  /** just signed up without an inviter code: home opens "Siapa yang mengajak kamu?" once */
  askReferrer: boolean;
  setAskReferrer: (v: boolean) => void;
  setPendingGoogle: (p: PendingGoogle | null) => void;
  hydrate: () => Promise<void>;
  signIn: (session: Session) => Promise<void>;
  signOut: () => Promise<void>;
  setAgent: (agent: AgentProfile) => void;
}

export const useAuth = create<AuthState>((set) => ({
  hydrated: false,
  token: null,
  agent: null,
  pendingGoogle: null,
  askReferrer: false,
  signedOutReason: null,
  setSignedOutReason: (signedOutReason) => set({ signedOutReason }),
  setAskReferrer: (askReferrer) => set({ askReferrer }),
  setPendingGoogle: (pendingGoogle) => set({ pendingGoogle }),
  hydrate: async () => {
    const token = await getToken();
    set({ token, hydrated: true });
  },
  signIn: async (session) => {
    await setToken(session.token);
    set({ token: session.token, agent: session.agent, pendingGoogle: null, signedOutReason: null });
  },
  signOut: async () => {
    await setToken(null);
    set({ token: null, agent: null });
  },
  setAgent: (agent) => set({ agent }),
}));

setAuthDeniedHandler((err) => {
  const replacedOrLocked = err.code === 'SESSION_REPLACED' || err.code === 'ACCOUNT_LOCKED';
  useAuth.setState({ signedOutReason: replacedOrLocked ? err.message : null });
  useAuth.getState().signOut();
});
