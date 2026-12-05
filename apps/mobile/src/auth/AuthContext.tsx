import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { AuthResponse, AuthUser } from "@qm/shared";
import { createSession, type SessionState, type SignOutReason } from "./session";
import { sessionStorageForPlatform } from "./storage";

interface AuthContextValue {
  user: AuthUser | null;
  /** True while a stored session is being resumed at launch (QM-60). */
  restoring: boolean;
  /** Set when the session ended on its own (refresh rejected), so the welcome screen can say so. */
  sessionEnded: boolean;
  signIn: (session: AuthResponse) => Promise<void>;
  signOut: () => Promise<void>;
  /** fetch for authenticated API calls: adds the token, refreshes once on 401 and retries. */
  authFetch: (path: string, init?: RequestInit) => Promise<Response>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export const API_BASE_URL =
  process.env.EXPO_PUBLIC_API_URL ?? "http://localhost:3000/api/v1";

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState | null>(null);
  const [restoring, setRestoring] = useState(true);
  const [sessionEnded, setSessionEnded] = useState(false);

  const [session] = useState(() =>
    createSession({
      baseUrl: API_BASE_URL,
      storage: sessionStorageForPlatform,
      onChange: (next: SessionState | null, reason?: SignOutReason) => {
        setState(next);
        if (next) setSessionEnded(false);
        else if (reason === "expired") setSessionEnded(true);
      },
    }),
  );

  useEffect(() => {
    let alive = true;
    void session
      .restore()
      .catch(() => false)
      .finally(() => {
        if (alive) setRestoring(false);
      });
    return () => {
      alive = false;
    };
  }, [session]);

  const signIn = useCallback((s: AuthResponse) => session.signIn(s), [session]);
  const signOut = useCallback(() => session.signOut(), [session]);
  const authFetch = useCallback((path: string, init?: RequestInit) => session.authFetch(path, init), [session]);

  const value = useMemo(
    () => ({ user: state?.user ?? null, restoring, sessionEnded, signIn, signOut, authFetch }),
    [state?.user, restoring, sessionEnded, signIn, signOut, authFetch],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return ctx;
}
