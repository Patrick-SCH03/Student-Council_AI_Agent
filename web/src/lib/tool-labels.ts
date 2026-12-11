// 관리자 패널에서 지표 route를 사람이 읽는 이름으로 — '기능별 서버 처리'·'메뉴별 사용 현황'·회원 관리가 같은 이름을 쓴다.
// 서버 처리: route 'review-<단계>'. 브라우저 안 동작: 'review-use-<기능>' (api/app/usage.py ALLOWED와 같은 이름).

import { AUDIT, CHECKLIST, PLAN, REVIEW, WRITE } from "@/components/shell/nav";
import { KIT } from "@/lib/auditkit-model";
import { PROJECTS } from "@/lib/projects";
import { CHECKLISTS } from "@/lib/checklists";
import type { Menu } from "@/lib/usage";
import { WRITE_FORMS } from "@/lib/write-forms";

// 메뉴가 하나라도 빠지면 컴파일 오류(satisfies), 찾을 땐 서버가 준 아무 문자열로도 찾는다
export const MENU_LABELS: Record<string, string> = {
  plan: PLAN.label,
  review: REVIEW.label,
  write: WRITE.label,
  audit: AUDIT.label,
  checklist: CHECKLIST.label,
} satisfies Record<Menu, string>;

/** 서버 처리 route → [메뉴 id(없으면 ""), 기능] — 메뉴 이름은 nav에서 읽어 이름을 바꿔도 따라간다 */
const TOOL_LABELS: Record<string, [Menu | "", string]> = {
  "review-extract": ["review", "읽기"],
  "review-check": ["review", "점검"],
  "review-notes": ["review", "규정 메모"],
  "review-fix": ["review", "고치는 방법"],
  "review-plan": ["plan", "초안"],
  "review-plan-suggest": ["plan", "AI 초안 칸"],
  "review-minutes": ["write", "회의록 정리"],
  "review-law-ask": ["checklist", "더 물어보기"],
  "review-notice-draft": ["", "공고문 → 공지"],
  "review-audit-read": ["audit", "파일 읽기"],
  "review-audit-form": ["audit", "양식"],
  "review-audit-settle": ["audit", "정산서"],
  "review-audit-card": ["audit", "거래내역"],
  "review-audit-receipt": ["audit", "영수증 금액"],
  "review-audit-content": ["audit", "내용 점검"],
  "review-audit-draft": ["audit", "칸 초안"],
  "review-audit-fix": ["audit", "고치는 방법"],
  "review-audit-cross": ["audit", "대조"],
};


const ACTIONS: Record<string, string> = {
  "plan-word": "Word 받기",
  "plan-copy": "글 복사",
  "plan-save": "작업함 저장",
  "plan-edit": "표 고쳐 다시 만들기",
  "review-table": "읽어 온 표 고치기",
  "review-recheck": "고친 표로 다시 점검",
  "review-save": "작업함 저장",
  "write-minutes-save": "회의록 작업함 저장",
  "write-letter-number": "공문 번호 대장 기록",
  // v3.9.1에서 뺀 서식 — 옛 기록이 남아 있는 동안 이름만
  "write-meeting": "회의 공고 Word 받기 (뺀 서식)",
  "write-meeting-copy": "회의 공고 글 복사 (뺀 서식)",
  "audit-zip": "제출용 zip 만들기",
  "audit-bulk": "정리한 zip 한 번에 넣기",
  "audit-check": "자료 점검",
  "audit-organize": "영수증 자동 정리",
  "audit-settle-fix": "정산서 고쳐 받기",
  "audit-form-fix": "양식 고친 Word 받기",
  "checklist-consent-copy": "동의 문구 복사",
};

const topic = (id: string) => CHECKLISTS.find((c) => c.id === id)?.title ?? id;
const project = (id: string) => `${PROJECTS.find((p) => p.id === id)?.title ?? id} 사업`;
const slot = (no: string) => KIT.find((k) => String(k.no) === no)?.name ?? `${no}번 칸`;

/** 브라우저 안 동작('review-use-' 뒤) → [메뉴, 동작]. 모르는 이름이면 null */
function action(kind: string): [string, string] | null {
  const [menu, ...rest] = kind.split("-");
  if (menu === "open") {
    const [m, sub, pid] = rest;
    if (MENU_LABELS[m] && sub === "project") return [MENU_LABELS[m], `${project(pid)} 보기`];
    return MENU_LABELS[m] ? [MENU_LABELS[m], sub ? `${topic(sub)} 보기` : "열기"] : null;
  }
  const head = MENU_LABELS[menu];
  if (!head) return null;
  const [a, b] = rest;
  if (ACTIONS[kind]) return [head, ACTIONS[kind]];
  const form = menu === "write" ? WRITE_FORMS.find((f) => f.id === a) : undefined;
  if (form) return [head, `${form.label} ${b === "copy" ? "글 복사" : `${form.file} 받기`}`];
  if (menu === "audit" && (a === "slot" || a === "none")) return [head, `${b}) ${slot(b)} ${a === "slot" ? "넣기" : "자료 없음"}`];
  if (menu === "checklist" && a === "project") return [head, `${project(b)} 모두 확인`];
  if (menu === "checklist" && b === "done") return [head, `${topic(a)} 모두 확인`];
  return [head, rest.join("-")];
}

/** route → [메뉴, 기능]. 메뉴를 모르면 메뉴 칸이 빈다 */
function parts(route: string): [string, string] {
  const known = TOOL_LABELS[route];
  if (known) return [known[0] && MENU_LABELS[known[0]], known[1]];
  const use = route.startsWith("review-use-") ? action(route.slice("review-use-".length)) : null;
  return use ?? ["", route.replace(/^review-/, "")];
}

/** '메뉴 · 기능' — 관리자 패널 표·회원 상세 */
export const toolLabel = (route: string): string => parts(route).filter(Boolean).join(" · ");

/** 기능 이름만 — 메뉴 줄 아래에 붙일 때 */
export const featureLabel = (route: string): string => parts(route)[1];
