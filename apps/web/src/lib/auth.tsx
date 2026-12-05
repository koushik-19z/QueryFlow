import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getToken, isApiError, setToken, setUnauthorizedHandler } from "./api/client";
import { getMe, login as loginRequest, register as registerRequest } from "./api/endpoints";
import type { AuthResponse, MeResponse, RegisterRequest, User } from "./api/types";

export const ME_QUERY_KEY = ["me"] as const;

interface AuthContextValue {
  user: User | null;
  token: string | null;
  isAuthenticated: boolean;
  /** True while a stored token is being verified on first load. */
  isLoading: boolean;
  /** Set when the session ended because the server answered 401 (shown on the login page). */
  sessionExpired: boolean;
  /** Set when the stored session could not be verified because the API was unreachable. */
  bootError: unknown;
  retryBoot(): void;
  login(email: string, password: string): Promise<void>;
  register(input: RegisterRequest): Promise<void>;
  logout(): void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [token, setTokenState] = useState<string | null>(() => getToken());
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(() => getToken() !== null);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [bootError, setBootError] = useState<unknown>(null);
  const [bootAttempt, setBootAttempt] = useState(0);
  const bootedFor = useRef<string | null>(null);

  const clearSession = useCallback(() => {
    setToken(null);
    setTokenState(null);
    setUser(null);
    queryClient.clear();
  }, [queryClient]);

  const applySession = useCallback(
    (auth: AuthResponse) => {
      setToken(auth.access_token);
      queryClient.clear();
      const me: MeResponse = { user: auth.user, workspaces: auth.workspaces, default_workspace_id: auth.default_workspace_id };
      queryClient.setQueryData(ME_QUERY_KEY, me);
      bootedFor.current = auth.access_token;
      setUser(auth.user);
      setTokenState(auth.access_token);
      setSessionExpired(false);
      setBootError(null);
      setIsLoading(false);
    },
    [queryClient],
  );

  // A 401 on any authenticated request ends the session; RequireAuth then redirects to /login.
  useEffect(() => {
    setUnauthorizedHandler(() => {
      setSessionExpired(true);
      clearSession();
    });
    return () => setUnauthorizedHandler(null);
  }, [clearSession]);

  // Verify a token restored from sessionStorage.
  useEffect(() => {
    if (!token) {
      setIsLoading(false);
      return;
    }
    if (bootedFor.current === token) return;
    let cancelled = false;
    setIsLoading(true);
    setBootError(null);
    getMe()
      .then((me) => {
        if (cancelled) return;
        bootedFor.current = token;
        queryClient.setQueryData(ME_QUERY_KEY, me);
        setUser(me.user);
        setIsLoading(false);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        if (isApiError(error) && error.status === 401) {
          clearSession(); // the 401 handler has already run; this is a no-op safety net
        } else {
          setBootError(error);
        }
        setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token, bootAttempt, clearSession, queryClient]);

  const login = useCallback(
    async (email: string, password: string) => {
      const auth = await loginRequest({ email: email.trim(), password });
      applySession(auth);
    },
    [applySession],
  );

  const register = useCallback(
    async (input: RegisterRequest) => {
      const auth = await registerRequest(input);
      applySession(auth);
    },
    [applySession],
  );

  const logout = useCallback(() => {
    setSessionExpired(false);
    bootedFor.current = null;
    clearSession();
  }, [clearSession]);

  const retryBoot = useCallback(() => setBootAttempt((n) => n + 1), []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      token,
      isAuthenticated: !!token && !!user,
      isLoading,
      sessionExpired,
      bootError,
      retryBoot,
      login,
      register,
      logout,
    }),
    [user, token, isLoading, sessionExpired, bootError, retryBoot, login, register, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>.");
  return ctx;
}
