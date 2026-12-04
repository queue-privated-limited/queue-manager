import { createContext, useContext, useState, type ReactNode } from "react";
import type { AuthResponse, AuthTokens, AuthUser } from "@qm/shared";

interface AuthContextValue {
  user: AuthUser | null;
  tokens: AuthTokens | null;
  signIn: (session: AuthResponse) => void;
  signOut: () => void;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export const API_BASE_URL =
  process.env.EXPO_PUBLIC_API_URL ?? "http://localhost:3000/api/v1";

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [tokens, setTokens] = useState<AuthTokens | null>(null);

  function signIn(session: AuthResponse) {
    setUser(session.user);
    setTokens(session.tokens);
  }

  function signOut() {
    setUser(null);
    setTokens(null);
  }

  return (
    <AuthContext.Provider value={{ user, tokens, signIn, signOut }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return ctx;
}
