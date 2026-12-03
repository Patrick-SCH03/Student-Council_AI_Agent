"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

import {
  type User,
  deleteAccount,
  fetchMe,
  forgetLocal,
  loginWithGoogle,
  logout as apiLogout,
  setContribute,
} from "@/lib/auth";

type AuthState = {
  /** undefined = 확인 중, null = 로그인 안 함 */
  user: User | null | undefined;
  login: (credential: string) => Promise<void>;
  logout: () => Promise<void>;
  /** 본인 계정 삭제 — 이 브라우저의 그 계정 자료도 함께 지운다 */
  remove: () => Promise<void>;
  /** 서비스 개선 선택 동의 바꾸기 (실패하면 던진다) */
  contribute: (agree: boolean) => Promise<void>;
};

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null | undefined>(undefined);

  useEffect(() => {
    let alive = true;
    fetchMe()
      .then((u) => alive && setUser(u))
      // 서버에 닿지 않으면 로그인 안 한 것으로 본다 — 익명 기능(규정 질문)은 그대로 쓴다
      .catch(() => alive && setUser(null));
    return () => {
      alive = false;
    };
  }, []);

  const login = useCallback(async (credential: string) => {
    setUser(await loginWithGoogle(credential));
  }, []);

  // 실패하면 그대로 던진다 — 호출한 화면이 안내한다 (로그인 상태는 바꾸지 않음)
  const logout = useCallback(async () => {
    await apiLogout();
    setUser(null);
  }, []);

  const remove = useCallback(async () => {
    const email = user?.email;
    await deleteAccount();
    if (email) {
      try {
        forgetLocal(email, window.localStorage);
      } catch {
        // 저장소 차단 환경 — 지울 것도 없다
      }
    }
    setUser(null);
  }, [user]);

  const contribute = useCallback(async (agree: boolean) => {
    setUser(await setContribute(agree));
  }, []);

  const value = useMemo(
    () => ({ user, login, logout, remove, contribute }),
    [user, login, logout, remove, contribute],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth는 AuthProvider 안에서만 써요");
  return ctx;
}
