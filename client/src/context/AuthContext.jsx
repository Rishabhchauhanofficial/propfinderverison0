import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import * as api from '../api/client.js';

const AuthContext = createContext(null);

// Accept both { user: {...} } and a bare user object from the API.
const unwrapUser = (data) => data?.user ?? data ?? null;

/** Forget this browser's chat after logout so the next person on the device doesn't see it. */
function clearBrowserSession() {
  try {
    const ls = window.localStorage;
    for (const k of Object.keys(ls)) if (k === 'pf_chat_session' || k.startsWith('nd_chat_cache_')) ls.removeItem(k);
    window.sessionStorage.removeItem('nd_chat_open');
  } catch {
    /* storage blocked */
  }
  document.cookie = 'nd_chat_sid=; path=/; max-age=0; samesite=lax';
  // Stop Google One Tap from signing straight back in.
  try {
    window.google?.accounts?.id?.disableAutoSelect();
  } catch {
    /* Google script not loaded */
  }
}

export function AuthProvider({ children }) {
  const [token, setToken] = useState(() => api.getStoredToken());
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(() => Boolean(api.getStoredToken()));
  // Set when the server ended this device's session (signed out elsewhere, password changed, suspended).
  const [sessionEnded, setSessionEnded] = useState(false);

  // Hydrate the user from a stored token on first mount.
  useEffect(() => {
    if (!token) {
      setLoading(false);
      return undefined;
    }

    let cancelled = false;
    api
      .me()
      .then((data) => {
        if (!cancelled) setUser(unwrapUser(data));
      })
      .catch((err) => {
        if (cancelled) return;
        // Only drop the session when the server rejects the token.
        // A network error keeps the token so a reload can try again.
        if (err?.response?.status === 401 || err?.response?.status === 403) {
          api.setStoredToken(null);
          setToken(null);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
    // Runs once on mount by design; later sessions are set by login/register.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const persist = useCallback((nextToken, nextUser) => {
    api.setStoredToken(nextToken);
    setToken(nextToken);
    setUser(nextUser);
    if (nextToken) setSessionEnded(false);
  }, []);

  // Any request answered 401 drops the token (api/client.js); mirror it here.
  useEffect(() => {
    const onEnded = () => {
      if (!api.getStoredToken()) {
        setToken(null);
        setUser(null);
        setSessionEnded(true);
      }
    };
    // Logging out in another tab signs this tab out too.
    const onStorage = (e) => {
      if (e.key === api.TOKEN_KEY && !e.newValue) onEnded();
    };
    window.addEventListener('nd:session-ended', onEnded);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('nd:session-ended', onEnded);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const login = useCallback(
    async (credentials) => {
      const data = await api.login(credentials);
      const nextUser = unwrapUser(data);
      persist(data.token ?? null, nextUser);
      return nextUser;
    },
    [persist]
  );

  const register = useCallback(
    async (details) => {
      const data = await api.register(details);
      const nextUser = unwrapUser(data);
      persist(data.token ?? null, nextUser);
      return nextUser;
    },
    [persist]
  );

  /** Ends this device's session on the server, then clears it here (even if the server is unreachable). */
  const logout = useCallback(async () => {
    try {
      if (api.getStoredToken()) await api.logout();
    } catch {
      /* already ended or offline: still sign out locally */
    }
    clearBrowserSession();
    persist(null, null);
  }, [persist]);

  /** Signs out every device, this one included. */
  const logoutEverywhere = useCallback(async () => {
    try {
      await api.logoutAll();
    } finally {
      clearBrowserSession();
      persist(null, null);
    }
  }, [persist]);

  // Apply a session from any flow that returns { token, user } (OTP, Google, reset link).
  const setSession = useCallback(
    (data) => {
      const nextUser = unwrapUser(data);
      persist(data?.token ?? null, nextUser);
      return nextUser;
    },
    [persist]
  );

  // Refresh the user after profile edits.
  const updateUser = useCallback((next) => setUser(unwrapUser(next)), []);

  const value = useMemo(
    () => ({ user, token, loading, login, register, logout, logoutEverywhere, setSession, updateUser, sessionEnded, clearSessionEnded: () => setSessionEnded(false) }),
    [user, token, loading, login, register, logout, logoutEverywhere, setSession, updateUser, sessionEnded]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
