import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { getMe } from '../api';
import type { Tier } from '../tiers';
import { cognitoApi, decodeToken, type AuthConfig, type CognitoApi, type Tokens } from './cognito';

export interface User {
  id: string;
  email?: string;
}

interface AuthState {
  /** False until the sign-in settings load, and on a site deployed without accounts. */
  enabled: boolean;
  user: User | null;
  /** The listener's plan as the server has it (GET /api/me). Always 'free' when signed out. */
  tier: Tier;
  /** Bearer token for API calls; null while anonymous. Refreshes itself shortly before it expires. */
  getToken: () => Promise<string | null>;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (email: string, password: string) => Promise<void>;
  confirmSignUp: (email: string, code: string) => Promise<void>;
  resendCode: (email: string) => Promise<void>;
  forgotPassword: (email: string) => Promise<void>;
  resetPassword: (email: string, code: string, password: string) => Promise<void>;
  logout: () => void;
  /** Re-reads the plan from the server (after a checkout). */
  refreshAccount: () => Promise<void>;
}

const MOCK = import.meta.env.DEV && import.meta.env.VITE_MOCK === '1';
/** Refresh the token this long before it runs out, so a request never goes out with a dead one. */
const REFRESH_EARLY_MS = 5 * 60 * 1000;

const noop = async () => {};
const anonymous: AuthState = {
  enabled: false, user: null, tier: 'free', getToken: async () => null,
  signIn: noop, signUp: noop, confirmSignUp: noop, resendCode: noop, forgotPassword: noop, resetPassword: noop,
  logout: () => {}, refreshAccount: noop,
};

const AuthContext = createContext<AuthState>(anonymous);

/** Cognito in the deployed site (settings from /auth-config.json, written by the deploy); a fake in dev:mock. */
async function loadApi(): Promise<CognitoApi | null> {
  if (MOCK) return (await import('./mockCognito')).mockCognito;
  try {
    const res = await fetch('/auth-config.json', { cache: 'no-store' });
    if (!res.ok || !res.headers.get('content-type')?.includes('json')) return null;
    const config = await res.json() as AuthConfig;
    return config.userPoolId && config.clientId ? cognitoApi(config) : null;
  } catch {
    return null;
  }
}

/**
 * Sign-in for subscribers. The sign-in lives in memory only (no cookies or local storage, the client's rule),
 * so a page reload signs the listener out; free listening never needs it.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [api, setApi] = useState<CognitoApi | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [tier, setTier] = useState<Tier>('free');
  const tokens = useRef<Tokens | null>(null);
  const refreshing = useRef<Promise<string | null> | null>(null);
  const apiRef = useRef<CognitoApi | null>(null);

  useEffect(() => { loadApi().then((a) => { apiRef.current = a; setApi(a); }); }, []);

  const clear = useCallback(() => {
    tokens.current = null;
    setUser(null);
    setTier('free');
  }, []);

  // Stable identity: components use it in effect dependencies.
  const getToken = useCallback(async (): Promise<string | null> => {
    const t = tokens.current;
    const a = apiRef.current;
    if (!t || !a) return null;
    if (Date.now() < t.expiresAt - REFRESH_EARLY_MS) return t.idToken;
    refreshing.current ??= a.refresh(t.refreshToken)
      .then((fresh) => { tokens.current = fresh; return fresh.idToken; })
      .catch(() => { clear(); return null; }) // refresh expired or revoked: back to anonymous
      .finally(() => { refreshing.current = null; });
    return refreshing.current;
  }, [clear]);

  const refreshAccount = useCallback(async () => {
    if (!tokens.current) return;
    try {
      const me = await getMe(getToken);
      if (!tokens.current) return; // signed out while waiting
      if (me.user) setUser(me.user);
      setTier(me.tier);
    } catch (err) {
      console.warn('Could not load the account plan', err);
    }
  }, [getToken]);

  const value = useMemo<AuthState>(() => {
    if (!api) return { ...anonymous, getToken };
    return {
      enabled: true,
      user,
      tier,
      getToken,
      async signIn(email, password) {
        const t = await api.signIn(email, password);
        tokens.current = t;
        const claims = decodeToken(t.idToken);
        setUser({ id: String(claims.sub ?? ''), email: typeof claims.email === 'string' ? claims.email : email });
        await refreshAccount();
      },
      signUp: (email, password) => api.signUp(email, password),
      confirmSignUp: (email, code) => api.confirmSignUp(email, code),
      resendCode: (email) => api.resendCode(email),
      forgotPassword: (email) => api.forgotPassword(email),
      resetPassword: (email, code, password) => api.resetPassword(email, code, password),
      logout() {
        const t = tokens.current;
        clear();
        // Cancel the sign-in at Cognito too; signed out here either way.
        if (t?.refreshToken) api.signOut(t.refreshToken).catch(() => {});
      },
      refreshAccount,
    };
  }, [api, user, tier, getToken, refreshAccount, clear]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);
