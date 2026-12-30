import { createContext, use, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, ApiError } from "./api";
import { clearToken, loadToken, saveToken } from "./token-store";
import type { Session } from "./types";

type Value = {
  /** True until the saved sign-in has been read from the phone. */
  loading: boolean;
  token: string | null;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  /** Forgets a sign-in the server no longer accepts. */
  expire: () => void;
};
const Context = createContext<Value | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [token, setToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let current = true;
    loadToken().then((saved) => {
      if (!current) return;
      setToken(saved);
      setLoading(false);
    });
    return () => { current = false; };
  }, []);

  const expire = useCallback(() => {
    setToken(null);
    void clearToken();
  }, []);

  const signIn = useCallback(async (email: string, password: string) => {
    const result = await api<{ token?: string; session?: Session }>("auth/login", { method: "POST", body: { email, password } });
    if (!result.token || result.session?.role !== "CUSTOMER") {
      if (result.token) void api("auth/logout", { method: "POST", token: result.token }).catch(() => undefined);
      throw new ApiError(403, "This app is for customers. Staff sign in on the website.");
    }
    await saveToken(result.token);
    setToken(result.token);
  }, []);

  const signOut = useCallback(async () => {
    const old = token;
    expire();
    if (old) await api("auth/logout", { method: "POST", token: old }).catch(() => undefined);
  }, [token, expire]);

  const value = useMemo(() => ({ loading, token, signIn, signOut, expire }), [loading, token, signIn, signOut, expire]);
  return <Context value={value}>{children}</Context>;
}

export function useSession() {
  const value = use(Context);
  if (!value) throw new Error("useSession needs SessionProvider.");
  return value;
}
