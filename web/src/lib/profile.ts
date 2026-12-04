// 계정별로 기억하는 작성자 정보 — 기구·대수는 거의 바뀌지 않으니 다음에 기획 도우미를 열 때 미리 채운다.
// 이 브라우저에만 둔다(서버에 저장하지 않음 — 내 작업함과 같은 원칙). 저장소가 막혀 있으면 조용히 기억하지 않는다.

import { type Store, browserStore } from "./storage.ts";
import { type Letterhead, OPEN_KINDS } from "./writer.ts";

export type Profile = { org: string; term: string };

const keyFor = (owner: string) => `profile:${owner}`;

export function loadProfile(owner: string, store: Store | null = browserStore()): Profile | null {
  if (!store) return null;
  try {
    const p = JSON.parse(store.getItem(keyFor(owner)) ?? "null") as Partial<Profile> | null;
    if (!p) return null;
    return { org: typeof p.org === "string" ? p.org : "", term: typeof p.term === "string" ? p.term : "" };
  } catch {
    return null;
  }
}

/** 기구 이름을 적은 그대로 맞춘다(비우면 비운다) — 사용자가 '우리 기구' 칸을 직접 고쳤을 때 */
export function setProfileOrg(owner: string, org: string, store: Store | null = browserStore()): void {
  if (!store) return;
  const prev = loadProfile(owner, store) ?? { org: "", term: "" };
  try {
    store.setItem(keyFor(owner), JSON.stringify({ ...prev, org: org.trim() }));
  } catch {
    // 용량 초과 등은 무시
  }
}

/** 계정별로 이 브라우저에 두는 것들 — 계정을 지우거나 정리하면 모두 지운다(auth.forgetLocal) */
const ACCOUNT_PREFIXES = ["workspace", "profile", "letterhead", "audit-kit", "used-open"] as const;

export function forgetLocal(email: string, store: Pick<Storage, "removeItem"> | null): void {
  for (const prefix of ACCOUNT_PREFIXES) store?.removeItem(`${prefix}:${email}`);
}

const letterKey = (owner: string) => `letterhead:${owner}`;
const LETTERHEAD_KEYS: (keyof Letterhead)[] = ["post", "address", "web", "tel", "fax", "email", "open"];

/** 공문 끝 칸 연락처(우편번호·주소·홈페이지·전화·전송·전자우편·공개 구분) — 기구마다 같으니 계정별로 기억한다 */
export function loadLetterhead(owner: string, store: Store | null = browserStore()): Partial<Letterhead> {
  if (!store) return {};
  try {
    const raw = JSON.parse(store.getItem(letterKey(owner)) ?? "null") as Record<string, unknown> | null;
    const out: Partial<Letterhead> = {};
    for (const k of LETTERHEAD_KEYS) if (raw && typeof raw[k] === "string") out[k] = (raw[k] as string).slice(0, 120);
    if (out.open && !(OPEN_KINDS as readonly string[]).includes(out.open)) delete out.open; // 고를 수 있는 값만
    return out;
  } catch {
    return {};
  }
}

export function rememberLetterhead(owner: string, next: Partial<Letterhead>, store: Store | null = browserStore()): void {
  if (!store) return;
  const out: Partial<Letterhead> = {};
  for (const k of LETTERHEAD_KEYS) if (typeof next[k] === "string") out[k] = next[k]!.trim().slice(0, 120);
  try {
    store.setItem(letterKey(owner), JSON.stringify(out));
  } catch {
    // 용량 초과 등은 무시
  }
}

/** 빈 값은 덮어쓰지 않는다 — 이번에 대수를 안 적었다고 지난번 값을 지우지 않게 */
export function rememberProfile(owner: string, next: Partial<Profile>, store: Store | null = browserStore()): void {
  if (!store) return;
  const prev = loadProfile(owner, store) ?? { org: "", term: "" };
  const merged: Profile = { org: next.org?.trim() || prev.org, term: next.term?.trim() || prev.term };
  if (!merged.org && !merged.term) return;
  try {
    store.setItem(keyFor(owner), JSON.stringify(merged));
  } catch {
    // 용량 초과 등은 무시
  }
}
