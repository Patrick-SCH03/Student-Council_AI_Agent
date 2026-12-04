// 행정 서식 작성 — 양식 채우기와 숫자 검산. 모두 브라우저 안에서 계산한다(이름·학번·서명 칸은 비워 둔다).
// 근거: 학생회 드라이브의 지급확인서 4종·경위서·예산 변경 사유서·공문 실물(2026-11-28 조사), 「재정·회계 세칙」 제16조·제31조·제32조.

import { josa, won } from "./format.ts";

export type Check = { ok: boolean; text: string };

/** 오늘 날짜 YYYY-MM-DD (브라우저 시간대 기준 — toISOString은 UTC라 한국 자정~오전 9시에 하루 전이 된다) */
export function localToday(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}


/* ---------------------------------------------------------------- 지급확인서 */

export type PaymentInput = {
  event: string;
  reason: string; // 심판 수당·상금·사례금·경품
  method: "계좌이체" | "상품권" | "현금";
  people: number;
  unit: number;
  times: number;
};

export function paymentChecks(p: PaymentInput): Check[] {
  const per = p.unit * p.times;
  const out: Check[] = [{ ok: true, text: `1인 ${won(per)} × ${p.people}명 = 합계 ${won(per * p.people)}` }];
  if (p.method === "현금") {
    out.push(
      per > 150_000
        ? { ok: false, text: "1인 15만 원을 넘으면 현금으로 줄 수 없어요(「재정·회계 세칙」 제31조 제3항). 계좌이체로 바꿔요." }
        : { ok: true, text: "현금이면 사전 승인과 수령인 성명·연락처가 적힌 수령증이 필요해요(제32조 제3항 제7호)." },
    );
  }
  if (/사례|강사|멘토|심판|수당/.test(p.reason) && per > 125_000) {
    out.push({ ok: false, text: "1인 125,000원을 넘는 사례금은 원천징수 대상일 수 있어요. 관계 법령 점검에서 확인해요." });
  }
  if (/상금|시상/.test(p.reason) && per > 250_000) {
    out.push({ ok: false, text: "1인 250,000원을 넘는 대회 상금은 원천징수 대상일 수 있어요. 관계 법령 점검에서 확인해요." });
  }
  // 대회 시상 경품은 위의 상금 규칙(필요경비 80%)을 따른다 — 추첨으로 주는 경품만
  // ('체육대회 경품'은 대부분 추첨이라 '대회'만으로는 빼지 않는다 — Fable 리뷰)
  if ((/추첨/.test(p.reason) || (/경품/.test(p.reason) && !/상금|시상/.test(p.reason))) && per > 50_000) {
    // 추첨 경품은 필요경비 의제가 없어 5만 원을 넘으면 전액 과세 (소득세법 제21조 제1항 제2호·제84조 제3호·제129조 제1항 제6호 라목)
    out.push({ ok: false, text: "추첨으로 주는 경품이 1인 5만 원을 넘으면 전액의 20%(지방소득세 별도) 원천징수 대상일 수 있어요. 관계 법령 점검에서 확인해요." });
  }
  return out;
}

export function paymentText(p: PaymentInput): string {
  const per = p.unit * p.times;
  const rows = Array.from(
    { length: Math.max(p.people, 1) },
    (_, i) => `${i + 1} |        |            |              | ${won(per)} |      `,
  );
  return [
    `지급 확인서`,
    ``,
    `행사명: ${p.event || "○○ 행사"}`,
    `지급 사유: ${p.reason || "○○"} (1인 ${won(p.unit)} × ${p.times}회)`,
    `지급 방법: ${p.method}`,
    `합계: ${won(per * p.people)} (${p.people}명)`,
    ``,
    `번호 | 성명 | 학과(소속) | 연락처 | 금액 | 서명`,
    ...rows,
    ``,
    `위 금액을 정히 수령하였음을 확인합니다.`,
    `20  .   .   .`,
  ].join("\n");
}

/* ---------------------------------------------------------------- 경위서 */

export type ItemRow = { name: string; qty: number; unit: number };

export function rowsTotal(rows: ItemRow[]): number {
  return rows.reduce((sum, r) => sum + r.qty * r.unit, 0);
}

export type IncidentInput = { date: string; what: string; causes: string[]; rows: ItemRow[]; stated: number | null; followUp: string };

export const CAUSES = ["가격 변동", "중복 결제", "수량 변경", "담당자 간 전달 누락", "환불·오입금"];

export function incidentChecks(c: IncidentInput): Check[] {
  const total = rowsTotal(c.rows);
  const out: Check[] = [{ ok: true, text: `금액표 합계 ${won(total)}` }];
  if (c.stated != null && c.stated !== total) {
    out.push({ ok: false, text: `적은 금액 ${won(c.stated)}이 금액표 합계와 ${won(Math.abs(c.stated - total))} 달라요.` });
  }
  if (!c.followUp.trim()) out.push({ ok: false, text: "재발 방지·후속 조치를 적어 주세요." });
  return out;
}

export function incidentText(c: IncidentInput): string {
  const lines = c.rows
    .filter((r) => r.name.trim())
    .map((r, i) => `  ${i + 1}) ${r.name}: ${r.qty.toLocaleString("ko-KR")} × ${won(r.unit)} = ${won(r.qty * r.unit)}`);
  return [
    `경위서`,
    ``,
    `1. 발생일: ${c.date || "20  .  .  ."}`,
    `2. 경위: ${c.what || "○○"}`,
    `3. 원인: ${c.causes.length ? c.causes.join(", ") : "○○"}`,
    `4. 관련 금액`,
    ...(lines.length ? lines : ["  1) ○○"]),
    `  합계: ${won(rowsTotal(c.rows))}`,
    `5. 후속 조치: ${c.followUp || "○○"}`,
    ``,
    `위와 같이 경위를 보고합니다.`,
    `20  .   .   .        작성자:            (서명)`,
  ].join("\n");
}

/* ---------------------------------------------------------------- 예산 변경 사유서 */

export type ChangeInput = { item: string; approved: number; spent: number; reserve: number; budgetTotal: number; reason: string };

export function changeNumbers(c: ChangeInput) {
  const over = c.spent - c.approved;
  return { over, reserveLeft: c.reserve - Math.max(over, 0) };
}

/** 예비비 사용 줄: 남으면 '남은 예비비', 모자라면 '예비비 초과' (음수 금액을 적지 않는다) */
export function reserveUse(c: ChangeInput): string {
  const { over, reserveLeft } = changeNumbers(c);
  const left = reserveLeft >= 0 ? `남은 예비비 ${won(reserveLeft)}` : `예비비 초과 ${won(-reserveLeft)}`;
  return `${won(over)} (편성 ${won(c.reserve)}, ${left})`;
}

export function changeChecks(c: ChangeInput): Check[] {
  const { over, reserveLeft } = changeNumbers(c);
  const out: Check[] = [];
  if (over <= 0) {
    out.push({ ok: true, text: `인준 금액 안에서 집행했어요 (남은 금액 ${won(-over)}).` });
    return out;
  }
  out.push({ ok: true, text: `초과 ${won(c.spent)} − ${won(c.approved)} = ${won(over)}` });
  out.push(
    reserveLeft >= 0
      ? { ok: true, text: `예비비 ${won(c.reserve)} − ${won(over)} = 남은 예비비 ${won(reserveLeft)}` }
      : { ok: false, text: `초과액이 예비비를 ${won(-reserveLeft)} 넘어요. 예비비 초과 집행은 처분 사유가 된 사례가 있어요.` },
  );
  if (c.budgetTotal > 0 && c.reserve * 10 > c.budgetTotal) {
    out.push({ ok: false, text: `예비비가 사업 예산의 10%(${won(c.budgetTotal / 10)})를 넘어요(「재정·회계 세칙」 제16조).` });
  }
  return out;
}

export function changeText(c: ChangeInput): string {
  const { over } = changeNumbers(c);
  return [
    `예산 변경 사유서`,
    ``,
    `1. 항목: ${c.item || "○○"}`,
    `2. 인준 금액: ${won(c.approved)}`,
    `3. 실제 집행 금액: ${won(c.spent)}`,
    `4. ${over > 0 ? `초과 금액: ${won(over)}` : `남은 금액: ${won(-over)}`}`,
    ...(over > 0 ? [`5. 예비비 사용: ${reserveUse(c)}`] : []),
    `${over > 0 ? 6 : 5}. 변경 사유: ${c.reason || "○○"}`,
    ``,
    `위와 같은 사유로 예산 변경을 보고합니다.`,
  ].join("\n");
}

/* ---------------------------------------------------------------- 공문 */

export type LetterInput = {
  number: string;
  date: string; // YYYY-MM-DD
  to: string;
  cc: string;
  title: string;
  body: string;
  attachments: string;
  from: string;
  drafter?: string; // 기안자 직위·이름 (예: 수석집행국장 홍길동)
  reviewer?: string; // 검토자 직위·이름 (선택)
  approver?: string; // 결재권자(발신 명의) 이름 — 직위는 발신 명의에서
  coop?: string; // 협조자
} & Partial<Letterhead>;

/** 기안문 끝 칸의 연락처 — 기구마다 거의 같아 계정별로 기억한다(lib/profile.ts) */
export type Letterhead = { post: string; address: string; web: string; tel: string; fax: string; email: string; open: string };
export const OPEN_KINDS = ["공개", "부분공개", "비공개"] as const;

export function letterChecks(l: LetterInput): Check[] {
  const out: Check[] = [];
  const year = l.date.slice(0, 4);
  const numberYear = l.number.match(/20\d{2}/)?.[0];
  if (year && numberYear && numberYear !== year)
    out.push({ ok: false, text: `문서번호 연도(${numberYear})가 시행일 연도(${year})와 달라요.` });
  const bodyYears = [...l.body.matchAll(/(20\d{2})\s*[.년-]/g)].map((m) => m[1]);
  const odd = bodyYears.filter((y) => year && y < year);
  if (odd.length)
    out.push({ ok: false, text: `본문에 지난 연도(${[...new Set(odd)].join(", ")})가 있어요. 복사하면서 남은 건 아닌지 확인해요.` });
  if (!l.title.trim()) out.push({ ok: false, text: "제목을 적어 주세요." });
  if (/사비/.test(l.title + l.body)) {
    out.push({
      ok: false,
      text: "사비 처리 허가 요청은 '허가 대상이 아니며 감사처분 사유가 될 수 있다'는 회신을 받은 사례가 있어요. 규정 질문으로 먼저 확인해요.",
    });
  }
  return out;
}

/* ---------------------------------------------------------------- 사령 공고 */
// 사령공개를 하지 않아 한 학기에 4개 단위가 처분을 받았다(2024-1 중앙 정기감사). 임면 공고문을 바로 만든다.

/** dept·grade: 사령에 적는 학과·학년(인사명령 꼴) — 비워도 된다 */
export type AppointRow = { kind: "임명" | "면직" | "사의수리"; role: string; name: string; dept?: string; grade?: string };
export type AppointInput = { org: string; date: string; rows: AppointRow[]; head: string };

export function appointChecks(a: AppointInput, org = ""): Check[] {
  const filled = a.rows.filter((r) => r.role.trim() && r.name.trim());
  const out: Check[] = [];
  if (!filled.length) out.push({ ok: false, text: "임면할 사람을 한 명 이상 적어 주세요." });
  if (!a.date) out.push({ ok: false, text: "효력 발생일을 적어 주세요." });
  const unit = a.org.trim() || org.trim();
  out.push(...consentChecks(filled.filter((r) => r.kind === "임명").map((r) => r.role), unit));
  return out;
}

/** 임명할 직책 중 의결기구의 동의·인준이 먼저 필요한 것 (사령 공고·결의서가 같이 쓴다) */
function consentChecks(roles: string[], unit: string): Check[] {
  const level = levelOf(unit);
  const hits = new Set<Consent>();
  for (const role of roles) for (const c of CONSENT) if (c.match(role, level)) hits.add(c);
  return [...hits].map((c) => ({ ok: false, text: `${josa(c.role, "은", "는")} ${c.need} 임명할 수 있어요(${c.basis}). 동의·인준을 받은 회의록을 함께 보관해요.` }));
}

// 임명 전에 의결기구의 동의·인준이 필요한 직책. '국장'은 기구 이름으로 총학생회·단과대학을 가른다(학과 학생회 국장은 해당 없음)
type Level = "central" | "college" | "other";
const levelOf = (unit: string): Level => (/총학생회|총대의원회/.test(unit) ? "central" : /대학/.test(unit) ? "college" : "other");
type Consent = { match: (role: string, level: Level) => boolean; role: string; need: string; basis: string };
const CONSENT: Consent[] = [
  {
    match: (r, l) => /집행국장/.test(r) || (l === "central" && /국장/.test(r)),
    role: "총학생회 수석집행국장·집행국장", need: "총대의원회의 동의를 얻어", basis: "중앙학생회칙 제57조 제2항",
  },
  {
    // 세칙은 '대의원총회의 임명동의를 받은 집행부 임원'을 전제로 두고, 구체적인 절차는 단과대학 학생회칙에 있다
    match: (r, l) => l === "college" && /국장/.test(r) && !/집행국장/.test(r),
    role: "단과대학 국장급 임원", need: "단과대학 대의원총회의 인준을 받아",
    basis: "단과대학 학생회칙, 단과대학ㆍ전공 학생자치에 관한 세칙 제46조 제1항 제2호",
  },
  { match: (r) => /예하기구/.test(r), role: "예하기구의 장", need: "총대의원회의 동의를 얻어", basis: "중앙학생회칙 제62조 제2항" },
  { match: (r) => /복지위원장/.test(r), role: "학생복지위원장", need: "대의원총회의 동의를 얻어", basis: "총학생회 조직 구성에 관한 세칙 제17조 제1항" },
  { match: (r) => /부총학생회장/.test(r), role: "궐위로 지명한 부총학생회장", need: "총대의원회 재적대의원 과반수의 찬성(인준)을 받아야", basis: "중앙학생회칙 제51조 제2항" },
  { match: (r) => /과대|학과\s*대표|급대표/.test(r), role: "학년별 과대표", need: "단과대학 대의원회의 동의를 받아", basis: "단과대학ㆍ전공 학생자치에 관한 세칙 제48조 제1항" },
];

/** 기구 이름에서 대표 직함을 만든다: '컴퓨터공학과 학생회' → '컴퓨터공학과 학생회장'. 모르면 빈 문자열 */
export function headOf(org: string): string {
  const o = org.trim();
  return /(학생회|위원회|연합회|대의원회)$/.test(o) ? `${o}${o.endsWith("위원회") ? " 위원장" : o.endsWith("대의원회") ? " 의장" : "장"}` : "";
}

/** org: 화면 위 '우리 기구' — 양식의 기구 이름·공고하는 사람을 비워 두면 이것으로 채운다 */
export function appointText(a: AppointInput, org = ""): string {
  const unit = a.org.trim() || org.trim();
  const date = a.date ? a.date.replace(/^(\d{4})-0?(\d{1,2})-0?(\d{1,2}).*/, "$1. $2. $3.") : "20  .  .  .";
  const grade = (g = "") => (g.trim() ? `${g.replace(/\s*학년\s*$/, "").trim()}학년` : "");
  const rows = a.rows
    .filter((r) => r.role.trim() || r.name.trim())
    .map((r) => "  " + [r.dept?.trim(), grade(r.grade), r.name || "○○○", r.role || "○○", r.kind].filter(Boolean).join("  "));
  return [
    `사령`,
    ``,
    `${josa(unit || "○○ 학생회", "은", "는")} 아래와 같이 임면하였음을 공고합니다.`,
    ``,
    ...(rows.length ? rows : ["  ○○○  ○○  임명"]),
    ``,
    `효력 발생일: ${date}`,
    ``,
    a.head.trim() || headOf(unit) || "○○ 학생회장",
  ].join("\n");
}

/** 두 날짜(YYYY-MM-DD…) 사이의 날 수 (b − a). 하나라도 비면 null */
export function daysBetween(a: string, b: string): number | null {
  const d = (s: string) => (/^\d{4}-\d{2}-\d{2}/.test(s) ? Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) : NaN);
  const n = (d(b) - d(a)) / 86_400_000;
  return Number.isFinite(n) ? n : null;
}

/** YYYY-MM-DD에 날을 더한다 */
export function addDays(iso: string, days: number): string {
  const t = new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) + days * 86_400_000);
  return t.toISOString().slice(0, 10);
}

/* ---------------------------------------------------------------- 회의 공고 (개회·결과) */
// 인하광장 공고의 4분의 1이 총회 개회·결과 공고다(2026-12 게시판 3,033건). 정족수·가결 여부를 회칙대로 계산한다.
// 근거: 총대의원회칙 제27조(상임위원회 의결)·제29조의2(7일 전 공고)·제30조(개의)·제50조(의결),
// 제65조·제66조(단과대학 총회 개의 1/3·의결), 제68조(단과대학 총회에 제28조~제33조 준용).

export type MeetingLevel = "central" | "college" | "standing" | "other";
export const MEETING_LEVELS: { id: MeetingLevel; label: string }[] = [
  { id: "central", label: "중앙총회 (총대의원회)" },
  { id: "college", label: "단과대학 총회 (대의원회)" },
  { id: "standing", label: "상임위원회" },
  { id: "other", label: "그 밖의 회의 (학과 운영위원회 등)" },
];
/** normal: 재적 과반 출석 + 출석 과반 찬성 · absolute: 재적 과반 찬성(권한대행 결정·부총학생회장 인준 등) */
export type MeetingItem = { title: string; rule: "normal" | "absolute"; yes: number | null; no: number | null; abstain: number | null };
export type MeetingInput = {
  kind: "notice" | "result";
  level: MeetingLevel;
  body: string; // 회의를 여는 기구 (예: 공과대학 대의원회)
  name: string; // 회의 이름 (예: 2학기 3차 정기총회)
  when: string; // YYYY-MM-DDTHH:mm
  place: string;
  posted: string; // 공고일 YYYY-MM-DD
  seats: number | null; // 재적
  present: number | null; // 출석
  items: MeetingItem[];
  head: string; // 공고하는 사람 (비우면 기구 이름으로 '○○ 의장')
};

const OPEN_RULE: Record<MeetingLevel, { ok: (present: number, seats: number) => boolean; label: string; basis: string }> = {
  central: { ok: (p, s) => p * 2 > s, label: "재적 과반수 출석", basis: "총대의원회칙 제30조 제1항" },
  college: { ok: (p, s) => p * 3 >= s, label: "재적 3분의 1 이상 출석", basis: "총대의원회칙 제65조" },
  standing: { ok: (p, s) => p * 2 > s, label: "재적 과반수 출석", basis: "총대의원회칙 제27조 제1항" },
  other: { ok: (p, s) => p * 2 > s, label: "재적 과반수 출석", basis: "자치회칙의 정족수를 함께 확인" },
};
const VOTE_BASIS: Record<MeetingLevel, string> = {
  central: "총대의원회칙 제50조",
  college: "총대의원회칙 제66조",
  standing: "총대의원회칙 제27조 제1항",
  other: "자치회칙의 정족수를 함께 확인",
};

/** 안건 결과 이름: 가결 · 부결 · 의결 불가(의결 정족수 미달) */
export const outcomeLabel = (r: { pass: boolean; void?: boolean }) => (r.void ? "의결 불가" : r.pass ? "가결" : "부결");

/** 결과를 매길 수 있는 회의인가: 재적이 있고, 출석이 재적 이하이고, 개의 정족수를 채웠다 (Word 결과 칸도 이것으로 가린다) */
export function meetingOpened(m: Pick<MeetingInput, "level" | "seats" | "present">): boolean {
  const seats = m.seats ?? 0;
  const present = m.present ?? 0;
  return seats > 0 && present <= seats && OPEN_RULE[m.level].ok(present, seats);
}

/** 안건 하나의 결과. 표가 비었거나 표 수가 출석보다 많으면(잘못 적음) null */
export function itemOutcome(it: MeetingItem, seats: number, present: number): { pass: boolean; void?: boolean; why: string } | null {
  if (it.yes == null) return null;
  if ((it.yes ?? 0) + (it.no ?? 0) + (it.abstain ?? 0) > present || present > seats) return null;
  if (it.rule === "absolute")
    return it.yes * 2 > seats
      ? { pass: true, why: `찬성 ${it.yes}명이 재적 ${seats}명의 과반수예요` }
      : { pass: false, why: `찬성 ${it.yes}명이 재적 ${seats}명의 과반수(${Math.floor(seats / 2) + 1}명)에 못 미쳐요` };
  if (present * 2 <= seats) return { pass: false, void: true, why:`출석 ${present}명이 재적 과반수에 못 미쳐 의결할 수 없어요` };
  if (it.no != null && it.yes === it.no) return { pass: false, why: "찬성과 반대가 같아 부결이에요" };
  return it.yes * 2 > present
    ? { pass: true, why: `찬성 ${it.yes}명이 출석 ${present}명의 과반수예요` }
    : { pass: false, why: `찬성 ${it.yes}명이 출석 ${present}명의 과반수(${Math.floor(present / 2) + 1}명)에 못 미쳐요` };
}

export function meetingChecks(m: MeetingInput): Check[] {
  const out: Check[] = [];
  const items = m.items.filter((i) => i.title.trim());
  if (!items.length) out.push({ ok: false, text: "안건을 하나 이상 적어 주세요." });
  if (m.kind === "notice") {
    if (!m.when) out.push({ ok: false, text: "회의 일시를 적어 주세요. 공고에는 일시와 장소가 들어가야 해요(총대의원회칙 제29조의2)." });
    if (!m.place.trim()) out.push({ ok: false, text: "장소를 적어 주세요(총대의원회칙 제29조의2)." });
    const gap = daysBetween(m.posted, m.when);
    if (gap != null && (m.level === "central" || m.level === "college")) {
      const basis = m.level === "central" ? "총대의원회칙 제29조의2" : "총대의원회칙 제29조의2, 제68조 준용";
      const due = addDays(m.when.slice(0, 10), -7);
      out.push(
        gap < 0
          ? { ok: false, text: "공고일이 회의일보다 늦어요. 날짜를 확인해 주세요." }
          : gap > 7
            ? { ok: true, text: `개의일 ${gap}일 전 공고예요 — 7일 전 공고 기준을 지켜요(${basis}).` }
            : gap === 7
              ? { ok: true, text: `딱 7일 전 공고예요(${basis}). 날 수를 세는 방법에 따라 모자랄 수 있으니 하루 일찍 올리면 안전해요.` }
              : { ok: false, text: `개의일 ${gap}일 전 공고예요. 총회 일정은 7일 전까지 공고해야 해요(${basis}) — ${due}까지.` },
      );
    }
    return out;
  }
  const seats = m.seats ?? 0;
  const present = m.present ?? 0;
  if (!seats) {
    out.push({ ok: false, text: "재적 인원을 적어 주세요 — 정족수를 계산해요." });
    return out;
  }
  if (present > seats) {
    out.push({ ok: false, text: `출석 ${present}명이 재적 ${seats}명보다 많아요.` });
    return out;
  }
  const open = OPEN_RULE[m.level];
  if (!open.ok(present, seats)) {
    const lapse = m.level === "central" || m.level === "college" ? " 개의 시각부터 30분이 지나면 유회를 선포할 수 있어요(제30조 제2항)." : "";
    out.push({ ok: false, text: `출석 ${present}명 — ${open.label}에 못 미쳐 개의할 수 없어요(${open.basis}).${lapse}` });
    return out;
  }
  out.push({ ok: true, text: `재적 ${seats}명 중 ${present}명 출석 — ${josa(open.label, "으로", "로")} 개의해요(${open.basis}).` });
  if (m.level === "college" && present * 2 <= seats)
    out.push({ ok: false, text: "개의는 되지만 재적 과반수가 출석하지 않아 일반 안건은 의결할 수 없어요(총대의원회칙 제66조 제1항)." });
  items.forEach((it, i) => {
    const votes = (it.yes ?? 0) + (it.no ?? 0) + (it.abstain ?? 0);
    if (votes > present) out.push({ ok: false, text: `${i + 1}번 안건: 찬성·반대·기권 합계 ${votes}명이 출석 ${present}명보다 많아요.` });
    const r = itemOutcome(it, seats, present);
    if (r) out.push({ ok: !r.void, text: `${i + 1}번 안건 ${outcomeLabel(r)} — ${r.why} (${it.rule === "absolute" ? "재적 과반수 찬성" : VOTE_BASIS[m.level]}).` });
  });
  return out;
}

/** 회의 공고를 내는 사람: 비우면 기구 이름으로 ('공과대학 대의원회' → '공과대학 대의원회 의장') */
export const meetingHead = (m: MeetingInput, org = "") => m.head.trim() || headOf(m.body.trim() || org) || "○○ 의장";

/* ---------------------------------------------------------------- 봉사장학금 수령자 명단 공개 */
// 「봉사장학금 수령자 공개 세칙」(2025-01-20 시행): 동의한 사람만 성명(한 글자 *)·학과·입학연도·수령액·직책,
// 동의하지 않은 임원은 수만, 학기별 지급일로부터 15일 이내 인하광장에, 액수와 등록금 비율을 섞지 않는다.

export type ScholarRow = { name: string; dept: string; year: string; role: string; amount: number; agree: boolean };
export type ScholarInput = { org: string; term: string; paid: string; posted: string; unit: "원" | "%"; rows: ScholarRow[]; head: string };

/** 이름 중 한 글자를 별표로 (제5조 제1항 제2호): 홍길동 → 홍*동, 김민 → 김*.
 *  글자(한글·영문)만 남겨 가린다 — 띄어 쓴 이름('홍 길동')·괄호 속 학번이 그대로 나가지 않게(Fable 리뷰).
 *  이미 가린 이름('홍*동': 별표 하나 + 글자)은 그대로 */
export function maskName(name: string): string {
  const s = name.replace(/[^가-힣A-Za-z*]/g, "");
  if (/^[가-힣A-Za-z]\*[가-힣A-Za-z]*$/.test(s)) return s; // 둘째 글자를 이미 가렸다 ('홍길동*'은 다시 가린다)
  const chars = [...s.replace(/\*/g, "")];
  if (!chars.length) return "";
  if (chars.length === 1) return "*";
  chars[1] = "*";
  return chars.join("");
}

/** 입학연도만 남긴다: '2023'·'23'·'23학번' → '2023' (1990년~올해+1). 학번처럼 긴 숫자·엉뚱한 연도는 공개하지 않는다(빈 값) */
export function entryYear(s: string, now: Date = new Date()): string {
  const t = s.trim().replace(/\s*(학번|년도?|입학)$/, "");
  const y = /^\d{4}$/.test(t) ? +t : /^\d{2}$/.test(t) ? 2000 + +t : 0;
  return y >= 1990 && y <= now.getFullYear() + 1 ? String(y) : "";
}

/** 공고문 칸에서 숫자 덩어리(학번·전화 등 5자리 이상)를 뺀다 — 세칙이 정한 것 말고는 싣지 않는다(제5조 제1항 제2호) */
export const scrubDigits = (s: string) => s.replace(/[\d-]{5,}/g, "").replace(/\s{2,}/g, " ").trim();
const hasDigits = (s: string) => /\d{5,}|\d{2,4}-\d{3,4}-\d{4}/.test(s);

export const scholarListed = (s: ScholarInput) => s.rows.filter((r) => r.agree && r.name.trim());
export const scholarRefused = (s: ScholarInput) => s.rows.filter((r) => !r.agree && (r.name.trim() || r.dept.trim() || r.role.trim() || r.amount)).length;

export function scholarAmount(n: number, unit: ScholarInput["unit"]): string {
  return unit === "%" ? `${n}%` : won(n);
}

export function scholarChecks(s: ScholarInput): Check[] {
  const out: Check[] = [];
  const listed = scholarListed(s);
  const refused = scholarRefused(s);
  if (!listed.length && !refused) out.push({ ok: false, text: "수령자를 한 명 이상 적어 주세요." });
  if (!s.paid) out.push({ ok: false, text: "장학금 지급일을 적어 주세요 — 지급일로부터 15일 이내에 공개해야 해요(제3조 제1항)." });
  else {
    const gap = daysBetween(s.paid, s.posted);
    const due = addDays(s.paid, 15);
    out.push(
      gap != null && gap < 0
        ? { ok: false, text: "공개일이 장학금 지급일보다 앞서요. 날짜를 확인해 주세요." }
        : gap != null && gap > 15
          ? { ok: false, text: `지급일로부터 ${gap}일째예요. 공개 기한(${due})이 지났어요(제3조 제1항).` }
          : { ok: true, text: `공개 기한: ${due}까지 (지급일로부터 15일, 제3조 제1항).` },
    );
  }
  const leaky = listed.filter((r) => hasDigits(r.name) || hasDigits(r.dept) || hasDigits(r.role)).length;
  if (leaky)
    out.push({ ok: false, text: `이름·학과·직책 칸에 학번·전화 같은 숫자가 있어요(${leaky}명). 공고문에서는 뺐어요 — 세칙이 정한 것 말고는 싣지 않아요(제5조 제1항 제2호).` });
  out.push({ ok: true, text: `공개 ${listed.length}명, 공개에 동의하지 않은 임원 ${refused}명 — 동의하지 않은 사람은 수만 적어요(제3조 제1항 제4호).` });
  if (refused || listed.length)
    out.push({ ok: true, text: "공개 동의는 지급 요청 명단을 학교에 내기 전에 서면·온라인 설문으로 받고, 거부할 권리를 알려요(제4조)." });
  const badYear = listed.filter((r) => r.year.trim() && !entryYear(r.year));
  if (badYear.length)
    out.push({ ok: false, text: `입학연도는 '2023'처럼 연도만 적어요 — 학번 등 다른 정보는 공개하지 않아요(제5조 제1항 제2호). (${badYear.length}명, 공고문에서는 뺐어요)` });
  const noAmount = listed.filter((r) => !r.amount).length;
  if (noAmount) out.push({ ok: false, text: `수령액이 비어 있는 사람이 ${noAmount}명 있어요.` });
  if (s.unit === "%" && listed.some((r) => r.amount > 100)) out.push({ ok: false, text: "등록금 비율이 100%를 넘는 사람이 있어요. 금액이면 단위를 '원'으로 바꿔요 — 한 명단에서 섞어 쓰지 않아요(제5조 제1항 제3호)." });
  if (s.unit === "원" && listed.some((r) => r.amount > 0 && r.amount <= 100)) out.push({ ok: false, text: "100원 이하 금액이 있어요. 등록금 비율이면 단위를 '%'로 바꿔요 — 한 명단에서 섞어 쓰지 않아요(제5조 제1항 제3호)." });
  return out;
}

/* ---------------------------------------------------------------- 결의서 */
// 임명 동의·인준 안건에 붙이는 본인의 결의서(이름·학과·학번·약력·결의 내용). 총회 자료 결의서 39개의 꼴(2026-2학기).

export type PledgeInput = { org: string; role: string; name: string; dept: string; history: string; body: string; date: string };

export function pledgeChecks(p: PledgeInput, org = ""): Check[] {
  const unit = p.org.trim() || org.trim();
  const out: Check[] = [];
  if (!p.role.trim()) out.push({ ok: false, text: "결의하는 직책을 적어 주세요." });
  if (!p.body.trim()) out.push({ ok: false, text: "결의 내용을 적어 주세요 — 맡을 일과 각오를 몇 문장으로." });
  if (!p.history.trim()) out.push({ ok: false, text: "약력을 한 줄 이상 적으면 인준 심의에 도움이 돼요." });
  const role = p.role.replace(/\s+/g, "");
  if (/직무대행/.test(role))
    out.push({ ok: false, text: "직무대행은 준예산(재정·회계 세칙 제29조) 밖의 예산을 운용·집행할 수 없어요(같은 세칙 제30조 제1항)." });
  if (/권한대행/.test(role)) {
    if (/총학생회장/.test(role))
      out.push({ ok: false, text: "총학생회장·부총학생회장이 모두 궐위되면 대의원총회 의결로 권한대행을 정해요(중앙학생회칙 제51조 제3항)." });
    else if (/학생회장/.test(role) && levelOf(unit) === "college")
      out.push({ ok: false, text: "단과대학 학생회장 권한대행은 단과대학 대의원총회가 재적 대의원 과반수의 찬성으로 정해요(단과대학ㆍ전공 학생자치에 관한 세칙 제45조 제2항)." });
    out.push({ ok: true, text: "권한대행은 재정·회계 세칙에서 정한 예산을 집행할 수 있어요(제30조 제2항)." });
  } else out.push(...consentChecks([p.role], unit));
  return out;
}
