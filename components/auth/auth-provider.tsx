"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  fetchCurrentSession,
  logoutSession,
  type AuthUser,
} from "@/lib/auth";

interface AuthContextValue {
  user: AuthUser | null;
  expiresAt: string | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<AuthUser | null>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async (signal?: AbortSignal): Promise<AuthUser | null> => {
    setError(null);
    try {
      const session = await fetchCurrentSession(signal);
      if (signal?.aborted) return null;
      if (!session) {
        setUser(null);
        setExpiresAt(null);
        return null;
      }
      setUser(session.user);
      setExpiresAt(session.session.expiresAt);
      return session.user;
    } catch {
      if (signal?.aborted) return null;
      setUser(null);
      setExpiresAt(null);
      setError("Unable to verify your session right now.");
      return null;
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [refresh]);

  const logout = useCallback(async () => {
    await logoutSession();
    setUser(null);
    setExpiresAt(null);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({ user, expiresAt, loading, error, refresh, logout }),
    [user, expiresAt, loading, error, refresh, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return context;
}
