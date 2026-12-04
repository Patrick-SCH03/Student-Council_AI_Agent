// 업무 메뉴 사용 기록 — 브라우저 안에서 끝나 서버가 모르는 동작(메뉴 열기·Word 받기·제출 zip·점검표 주제)을
// 내용 없이 종류만 서버에 알린다(POST /api/usage). 관리자 패널 '메뉴별 사용 현황'이 센다.
// 기록이 실패해도 화면 동작은 그대로 — 기다리지도, 오류를 보이지도 않는다.

import { API_BASE } from "./api";
import { todayKst } from "./format";
import { type Store, browserStore } from "./storage";

/** 사이드바 업무 메뉴 — 서버 db.MENUS와 같은 이름(화면 주소) */
export const MENUS = ["plan", "review", "write", "audit", "checklist"] as const;
export type Menu = (typeof MENUS)[number];

async function send(kind: string, failed: boolean): Promise<boolean> {
  try {
    const res = await fetch(`${API_BASE}/api/usage`, {
      method: "POST",
      credentials: "include",
      keepalive: true, // 받기 버튼 뒤 바로 다른 화면으로 가도 보내지게
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(failed ? { kind, failed } : { kind }),
    });
    return res.ok;
  } catch {
    return false; // 연결 실패·fetch가 없는 환경은 무시
  }
}

/** kind: 서버 app/usage.py ALLOWED에 있는 이름('open-<메뉴>', '<메뉴>-<동작>[-<세부>]'). 빈 이름이면 보내지 않는다(기록할 기능이 없는 화면). failed: 화면에서 만들기가 실패함 */
export function trackUse(kind: string, failed = false): void {
  if (kind) void send(kind, failed);
}

/** 메뉴·점검표 주제 열기('open-…')는 계정마다 하루 한 번만 보낸다(서버도 하루 한 번만 남긴다 — 여기선 요청 수만 줄인다).
 * 서버가 받은 뒤에만 표시한다 — 보내다 실패한 날 다시 열면 또 보내게 */
export function trackOpen(target: string, email: string, store: Store | null = browserStore()): void {
  const key = `used-open:${email}`; // 계정 정리 때 함께 지운다 (profile.forgetLocal)
  const today = todayKst();
  // 저장소가 없거나 막혀 있으면 매번 보낸다(서버가 하루 한 번만 남긴다)
  const read = (): Record<string, string> => {
    try {
      return JSON.parse(store?.getItem(key) ?? "{}") as Record<string, string>;
    } catch {
      return {};
    }
  };
  if (read()[target] === today) return;
  void send(`open-${target}`, false).then((ok) => {
    if (!ok || !store) return;
    try {
      // 오늘 것만 남긴다 — 지난 날짜가 쌓이지 않게
      const kept = Object.fromEntries(Object.entries(read()).filter(([, d]) => d === today));
      store.setItem(key, JSON.stringify({ ...kept, [target]: today }));
    } catch {
      // 저장소가 가득 찼으면 표시 없이 넘어간다
    }
  });
}

/** 주소 → 업무 메뉴 ('/write', '/write/…'). 메뉴 밖이면 null */
export function menuOf(pathname: string): Menu | null {
  const first = pathname.split("/")[1] ?? "";
  return (MENUS as readonly string[]).includes(first) ? (first as Menu) : null;
}
