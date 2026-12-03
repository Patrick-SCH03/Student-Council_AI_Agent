// 학교 계정 로그인 API. 세션은 백엔드가 httpOnly 쿠키로 관리한다 — 화면은 토큰을 직접 들지 않는다.

import { API_BASE } from "./api";
import { errorDetail } from "./http";

export type User = {
  email: string;
  name: string | null;
  role: "member" | "admin" | string;
  /** 서비스 개선 선택 동의 (계정 단위, 2026-12-03) */
  contribute?: boolean;
  /** 로그인 뒤 한 번 물어봤는가 — 아니면 화면이 한 번 묻는다 */
  contribute_asked?: boolean;
};

const opts: RequestInit = { credentials: "include" };

/** 로그인 상태. 로그인하지 않았으면 null (오류가 아니다). */
export async function fetchMe(): Promise<User | null> {
  const res = await fetch(`${API_BASE}/api/auth/me`, opts);
  if (res.status === 401) return null;
  if (!res.ok) throw new Error("로그인 상태를 확인하지 못했어요.");
  return (await res.json()).user as User;
}

/** Google이 준 ID 토큰을 서버에 넘겨 세션을 연다 */
export async function loginWithGoogle(credential: string): Promise<User> {
  const res = await fetch(`${API_BASE}/api/auth/google`, {
    ...opts,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ credential }),
  });
  if (!res.ok) throw new Error(await errorDetail(res, "로그인하지 못했어요. 잠시 후 다시 시도해 주세요."));
  return (await res.json()).user as User;
}

/** 서버가 세션을 폐기했을 때만 성공이다 — 실패를 숨기면 새로고침 때 같은 계정으로 다시 로그인돼 있다 */
export async function logout(): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/auth/logout`, { ...opts, method: "POST" });
  } catch {
    throw new Error("로그아웃하지 못했어요. 인터넷 연결을 확인하고 다시 시도해 주세요.");
  }
  if (!res.ok) throw new Error(await errorDetail(res, "로그아웃하지 못했어요. 잠시 후 다시 시도해 주세요."));
}

/** 서비스 개선 선택 동의 켜기·끄기 — 바뀐 계정 정보를 돌려준다 */
export async function setContribute(agree: boolean): Promise<User> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/auth/me/contribute`, {
      ...opts,
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agree }),
    });
  } catch {
    throw new Error("저장하지 못했어요. 인터넷 연결을 확인하고 다시 시도해 주세요.");
  }
  if (!res.ok) throw new Error(await errorDetail(res, "저장하지 못했어요. 잠시 후 다시 시도해 주세요."));
  return (await res.json()).user as User;
}

/** 본인 계정 삭제 — 서버의 계정·공문 번호 대장·개선용 자료를 지우고 로그인도 끝난다 */
export async function deleteAccount(): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/auth/me`, { ...opts, method: "DELETE" });
  } catch {
    throw new Error("계정을 지우지 못했어요. 인터넷 연결을 확인하고 다시 시도해 주세요.");
  }
  if (!res.ok) throw new Error(await errorDetail(res, "계정을 지우지 못했어요. 잠시 후 다시 시도해 주세요."));
}

/** 이 브라우저에 남은 그 계정의 작업함·기구 정보·감사 폴더 양식을 지운다 */
export function forgetLocal(email: string, store: Pick<Storage, "removeItem"> | null): void {
  for (const prefix of ["workspace", "profile", "audit-kit"]) store?.removeItem(`${prefix}:${email}`);
}

/** 이름 첫 글자(없으면 이메일 첫 글자) — 계정 동그라미에 쓴다 */
export function initial(user: User): string {
  return (user.name || user.email).trim().charAt(0).toUpperCase();
}
