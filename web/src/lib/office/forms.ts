// 문서 작성 탭의 입력 → 문서 블록 (Word 파일용). 양식은 2026-2 총회 자료에서 단위들이 실제로 쓰는 모양을 따른다:
// 공문은 '기관명 → 수신자·(경유)·제목 → 1. 2. → 붙임 … 끝. → 발신 명의 → 학생회장·협조자 / 시행·접수' 순서,
// 손으로 채울 칸은 줄 높이를 두어 A4 한 쪽이 비어 보이지 않게 한다.

import type { Minutes } from "../minutes-model.ts";
import type { AppointInput, AppointRow, ChangeInput, IncidentInput, LetterInput, MeetingInput, PaymentInput, PledgeInput, ScholarInput } from "../writer.ts";
import { josa, won } from "../format.ts";
import {
  changeNumbers,
  entryYear,
  headOf,
  itemOutcome,
  maskName,
  meetingHead,
  meetingOpened,
  outcomeLabel,
  reserveUse,
  rowsTotal,
  scholarAmount,
  scholarListed,
  scholarRefused,
  scrubDigits,
} from "../writer.ts";
import {
  ASM,
  type Block,
  type Cell,
  CONTENT_WIDTH,
  type OrderRow,
  PAGE_BODY,
  type TableBlock,
  type TocItem,
  cell,
  fillGap,
  isNoticeLine,
  labelTable,
  letterFill,
  officialDate,
  roughHeight,
  table,
  wrapLines,
} from "./blocks.ts";

const blankDate = "20    .     .     .";
/** 공문서 날짜 '2026. 9. 2.' (빈 값은 손으로 쓸 자리) */
const dotDate = officialDate;

const withSchool = (s: string) => (s.startsWith("인하대학교") ? s : `인하대학교 ${s}`);
/** 문서 머리(인하대 마크 + 기관명). 기구 이름을 안 적었으면 '인하대학교'만 */
const masthead = (org = ""): Block => ({ t: "masthead", org: org.trim() ? withSchool(org.trim()) : "인하대학교" });
/** 맺음: 확인 문장·날짜는 가운데, 서명은 오른쪽 */
const signOff = (statement: string, who: string): Block[] => [
  { t: "gap" },
  { t: "para", text: statement, align: "center" },
  { t: "para", text: blankDate, align: "center" },
  { t: "gap" },
  { t: "para", text: `${who}                    (서명)`, align: "right" },
];

/** 지급 확인서 — 받는 사람 수만큼 번호·금액 줄을 채우고, 8줄이 안 되면 빈 줄을 더해 손으로 더 적을 수 있게 한다 */
export function paymentBlocks(p: PaymentInput, org = ""): Block[] {
  const per = p.unit * p.times;
  const people = Math.max(p.people, 1);
  const sheet = table(
    ["번호", "성명", "학과(소속)", "연락처", "금액", "서명"],
    [
      ...Array.from({ length: people }, (_, i) => [cell(i + 1, { align: "center" }), "", "", "", cell(won(per), { align: "right" }), ""]),
      ...Array.from({ length: Math.max(0, 8 - people) }, () => ["", "", "", "", "", ""]),
    ],
    [8, 16, 22, 20, 16, 18],
  );
  sheet.rowLines = 1.3;
  return [
    masthead(org),
    { t: "title", text: "지 급 확 인 서" },
    labelTable([
      ["행사명", p.event || "○○ 행사"],
      ["지급 사유", `${p.reason || "○○"} (1인 ${won(p.unit)}${p.times > 1 ? ` × ${p.times}회 = ${won(per)}` : ""})`],
      ["지급 방법", p.method],
      ["지급일", blankDate],
      ["합계", cell(`${won(per * p.people)} (${p.people}명)`, { bold: true })],
    ]),
    sheet,
    ...signOff("위 금액을 정히 수령하였음을 확인합니다.", "확인자 : [직책] [이름]"),
    {
      t: "para",
      text: `※ 감사 제출 때 지급 확인서 원본과 함께 ${p.method === "현금" ? "수령증(성명·연락처)" : p.method === "상품권" ? "상품권 구매 확인서" : "계좌이체 확인증"}을 붙여요.`,
      small: true,
    },
  ];
}

export function incidentBlocks(c: IncidentInput, org = ""): Block[] {
  const rows = c.rows.filter((r) => r.name.trim());
  const money = table(
    ["품목", "수량", "단가", "금액"],
    [
      ...(rows.length ? rows : [{ name: "○○", qty: 0, unit: 0 }]).map((r) => [
        r.name,
        cell(r.qty.toLocaleString("ko-KR"), { align: "right" }),
        cell(won(r.unit), { align: "right" }),
        cell(won(r.qty * r.unit), { align: "right" }),
      ]),
      [cell("합계", { bold: true, span: 3 }), cell(won(rowsTotal(c.rows)), { bold: true, align: "right" })],
    ],
    [40, 15, 20, 25],
  );
  return [
    masthead(org),
    { t: "title", text: "경 위 서" },
    labelTable([
      ["작성자", "[소속] [직책] [이름]"],
      ["발생일", c.date || blankDate],
      ["경위", cell(c.what || "○○", { lines: 8 })],
      ["원인", cell(c.causes.length ? c.causes.join(", ") : "○○", { lines: 2 })],
      ["관련 금액", cell("", { table: money })],
      ["후속 조치", cell(c.followUp || "○○", { lines: 6 })],
    ]),
    ...signOff("위와 같이 경위를 보고합니다.", "작성자 : [직책] [이름]"),
  ];
}

export function changeBlocks(c: ChangeInput, org = ""): Block[] {
  const { over } = changeNumbers(c);
  const rows: [string, string | Cell][] = [
    ["항목", c.item || "○○"],
    ["인준 금액", won(c.approved)],
    ["실제 집행 금액", won(c.spent)],
    over > 0 ? ["초과 금액", won(over)] : ["남은 금액", won(-over)],
  ];
  if (over > 0) rows.push(["예비비 사용", reserveUse(c)]);
  rows.push(["변경 사유", cell(c.reason || "○○", { lines: 15 })], ["첨부 서류", cell("영수증·견적서 등 [   ]", { lines: 2 })]);
  return [
    masthead(org),
    { t: "title", text: "예 산 변 경 사 유 서" },
    labelTable(rows, 22),
    ...signOff("위와 같은 사유로 예산 변경을 보고합니다.", "작성자 : [직책] [이름]"),
  ];
}

/** 발신 명의(○○학과 학생회장)에서 기관명(○○학과 학생회)을 뽑는다 */
export function orgOf(from: string): string {
  // 직책 → 기구 (순서대로): 권한대행 떼기 → 띄어 쓴 직책 떼기('○○위원회 위원장') → (부)학생회장→학생회 → 위원장→위원회
  // → ○○회장→○○회 → 의장·대표 떼기
  const name = from
    .trim()
    .replace(/\s*(?:권한|직무)\s*대행$/, "")
    .replace(/\s+(?:부?위원장|부?회장|의장|대표)$/, "")
    .replace(/부?학생회장$/, "학생회")
    .replace(/위원장$/, "위원회")
    .replace(/(\S)회장$/, "$1회")
    .replace(/\s*(?:의장|대표|회장)$/, "")
    .trim();
  return name ? (/회$/.test(name) ? name : `${name} 학생회`) : "○○ 학생회";
}

/** 본문: 빈 줄로 나눈 문단마다 2., 3. 번호를 붙인다 (1.은 인사 문장). 문단 안의 줄바꿈(아래 목록)은 그대로 둔다 */
export function letterParagraphs(body: string): string[] {
  const parts = body
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  // '- 아 래 -'로 시작하는 문단은 번호 없이 앞 문단에 붙인다 (기안문: 2. … 아래와 같이 …\n- 아 래 -\n가. …)
  const merged: string[] = [];
  for (const p of parts.length ? parts : ["○○에 관하여 아래와 같이 요청드립니다."]) {
    if (isNoticeLine(p.split("\n")[0]) && merged.length) merged[merged.length - 1] += `\n\n${p}`;
    else merged.push(p);
  }
  return ["우리 학교의 무궁한 발전을 기원합니다.", ...merged].map((p, i) => `${i + 1}. ${p}`);
}

/** '수석집행국장 홍길동' → 직위·이름 (한 낱말이면 직위만) */
export function splitTitle(text: string): { title: string; name: string } {
  const s = text.trim().replace(/\s+/g, " ");
  const at = s.lastIndexOf(" ");
  return at < 0 ? { title: s, name: "" } : { title: s.slice(0, at), name: s.slice(at + 1) };
}

/** 발신 명의(○○학과 학생회장 권한대행)에서 결재권자 직위(학생회장 권한대행)만 */
export function approverTitle(from: string): string {
  const s = from.trim().replace(/^인하대학교\s*/, "");
  const acting = /\s*(권한|직무)\s*대행$/.exec(s);
  const role = (acting ? s.slice(0, acting.index) : s).split(/\s+/).at(-1) || "결재권자";
  return acting ? `${role} ${acting[1]}대행` : role;
}

/** 수신이 여럿('A, B' 또는 줄마다)이면 머리는 '수신자 참조', 목록은 발신 명의 아래로 (행정 기안문 작성법) */
export function recipientsOf(to: string): string[] {
  // 괄호 안 쉼표('총장(학생지원처장, 팀장)')는 한 수신자다
  const list: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of to) {
    if ("(（[".includes(ch)) depth++;
    else if (")）]".includes(ch)) depth = Math.max(0, depth - 1);
    if (depth === 0 && (ch === "\n" || ch === "," || ch === "，" || ch === "、")) {
      list.push(cur);
      cur = "";
    } else cur += ch;
  }
  list.push(cur);
  const out = list.map((s) => s.trim()).filter(Boolean);
  return out.length > 1 ? out : [];
}

/** 마지막 줄 끝에 '  끝.' (이미 있으면 그대로) */
const withEnd = (text: string) => (/끝\.\s*$/.test(text) ? text : `${text.replace(/\s+$/, "")}  끝.`);

/** 공문 — 행정업무규정 시행규칙 별지 제1호서식(기안문) · 인하대학교 총학생회 발신공문 칸 배치 */
export function letterBlocks(l: LetterInput): Block[] {
  const attachments = l.attachments
    .split(/\r?\n/)
    .map((a) => a.trim())
    .filter(Boolean);
  const paragraphs = letterParagraphs(l.body);
  // 붙임이 하나면 번호 없이, 여럿이면 1. 2. — 끝 표시는 붙임 끝(붙임이 없으면 본문 끝)에
  const listed = attachments.length > 1 ? attachments.map((a, i) => `${i + 1}. ${a}`) : attachments;
  const last = paragraphs.length - 1;
  if (listed.length) {
    listed[listed.length - 1] = withEnd(listed[listed.length - 1]);
    paragraphs[last] = paragraphs[last].replace(/\s*끝\.\s*$/, ""); // 끝 표시는 한 번만 — 붙임이 있으면 붙임 끝에
  } else paragraphs[last] = withEnd(paragraphs[last]);
  const from = l.from.trim() || "○○ 학생회장";
  const recipients = recipientsOf(l.to);
  const signers = [
    l.drafter?.trim() ? splitTitle(l.drafter) : { title: "담당자", name: "" },
    ...(l.reviewer?.trim() ? [splitTitle(l.reviewer)] : []),
    { title: approverTitle(from), name: l.approver?.trim() ?? "" },
  ];
  const doc = {
    t: "letter" as const,
    org: withSchool(orgOf(from)),
    to: recipients.length ? "수신자 참조" : l.to.trim() || "○○",
    via: "",
    cc: l.cc.trim(),
    title: l.title.trim() || "○○",
    paragraphs,
    attachments: listed,
    sender: withSchool(from),
    recipients,
    signers,
    coop: l.coop?.trim() ?? "",
    issue: `${l.number.trim() || "○○-20  -0000"} (${l.date ? officialDate(l.date) : "20  .  .  ."})`,
    receipt: "",
    post: l.post?.trim() ?? "",
    address: l.address?.trim() ?? "",
    web: l.web?.trim() ?? "",
    tel: l.tel?.trim() ?? "",
    fax: l.fax?.trim() ?? "",
    email: l.email?.trim() ?? "",
    open: l.open?.trim() || "공개",
  };
  return [{ ...doc, fill: letterFill(doc) }];
}

/** 사령 한 쪽에 넣는 사람 수 — 총학생회 인사명령은 쪽마다 3~4명, 다섯까지는 줄 간격을 좁혀 넣는다 */
const ORDER_PER_PAGE = 5;
const ORDER_MARK: Record<AppointRow["kind"], { pre: string; post: string }> = {
  임명: { pre: "任命", post: "" },
  면직: { pre: "", post: "免職\n면직" },
  사의수리: { pre: "", post: "辭意受理\n사의수리" },
};

/** 직책이 길면 소속과 직책을 두 줄로: '사무국 재무과장' → '사무국\n재무과장' (인사명령 표본 꼴) */
export function orderRole(role: string): string {
  const r = role.replace(/\s+/g, " ").trim();
  const cut = r.lastIndexOf(" ");
  return cut > 0 && [...r].length > 6 ? `${r.slice(0, cut)}\n${r.slice(cut + 1)}` : r;
}

/** 사령(辭令) — 인하대학교 총학생회 인사명령(2025-9) 꼴: 겹줄 테두리, '辭 令', 사람마다 학과·학년·성명·직책·任命/辭意受理, 날짜·명의 */
export function appointBlocks(a: AppointInput, org = ""): Block[] {
  const unit = a.org.trim() || org.trim();
  const filled = a.rows.filter((r) => r.role.trim() || r.name.trim());
  const people: OrderRow[] = (filled.length ? filled : [{ kind: "임명" as const, role: "○○", name: "○○○", dept: "", grade: "" }]).map((r) => ({
    dept: (r.dept ?? "").trim(),
    grade: gradeOf(r.grade ?? ""),
    name: r.name.trim() || "○○○",
    role: orderRole(r.role || "○○"),
    ...ORDER_MARK[r.kind],
  }));
  const pages = Array.from({ length: Math.ceil(people.length / ORDER_PER_PAGE) }, (_, i) => people.slice(i * ORDER_PER_PAGE, (i + 1) * ORDER_PER_PAGE));
  return [{ t: "order", title: "辭\u3000\u3000令", pages, date: dotDate(a.date), signer: withSchool(a.head.trim() || headOf(unit) || "○○ 학생회장") }];
}

const WEEK = "일월화수목금토";
/** '2026-09-02T18:00' → '2026. 9. 2.(수) 18:00' (시각이 없으면 날짜만, 비면 손으로 쓸 자리) */
export function whenText(when: string): string {
  if (!/^\d{4}-\d{2}-\d{2}/.test(when)) return `${blankDate}  :`;
  const day = WEEK[new Date(Date.UTC(+when.slice(0, 4), +when.slice(5, 7) - 1, +when.slice(8, 10))).getUTCDay()];
  const time = when.slice(11, 16);
  return `${dotDate(when.slice(0, 10))}(${day})${time ? ` ${time}` : ""}`;
}

/** 회의 이름 앞에 기구 이름: '공과대학 대의원회' + '2학기 3차 정기총회' */
const meetingTitleOf = (m: MeetingInput, org: string) => [m.body.trim() || org.trim(), m.name.trim() || "○○ 회의"].filter(Boolean).join(" ");

/** 회의 공고 — 개회 공고(일시·장소·안건)와 결과 공고(재적·출석·안건별 표결·가결/부결). 인하광장 총회 공고 꼴 */
export function meetingBlocks(m: MeetingInput, org = ""): Block[] {
  const items = m.items.filter((i) => i.title.trim());
  const list = items.length ? items : [{ title: "○○ 인준의 건", rule: "normal" as const, yes: null, no: null, abstain: null }];
  const title = meetingTitleOf(m, org);
  const head: Block[] = [masthead(m.body.trim() || org), { t: "title", text: m.kind === "notice" ? "개 회 공 고" : "결 과 공 고" }];
  const end: Block[] = [
    { t: "gap" },
    { t: "para", text: m.posted ? dotDate(m.posted) : blankDate, align: "center" },
    { t: "gap" },
    { t: "para", text: withSchool(meetingHead(m, org)), align: "center", big: true },
  ];
  if (m.kind === "notice") {
    const basis = m.level === "central" ? "「총대의원회칙」 제29조의2에 따라 " : m.level === "college" ? "「총대의원회칙」 제29조의2·제68조에 따라 " : "";
    return [
      ...head,
      { t: "para", text: `${basis}${josa(title, "을", "를")} 아래와 같이 공고합니다.` },
      { t: "gap" },
      labelTable([
        ["회 의 명", title],
        ["일    시", whenText(m.when)],
        ["장    소", m.place.trim() || "○○"],
      ]),
      { t: "subheading", text: "안건" },
      table(["번호", "안건"], list.map((it, i) => [cell(i + 1, { align: "center" }), it.title.trim() || "○○"]), [10, 90]),
      ...end,
    ];
  }
  const seats = m.seats ?? 0;
  const present = m.present ?? 0;
  const mark = (n: number | null) => cell(n == null ? "" : n, { align: "center" });
  return [
    ...head,
    { t: "para", text: `${title} 결과를 아래와 같이 공고합니다.` },
    { t: "gap" },
    labelTable([
      ["회 의 명", title],
      ["일    시", whenText(m.when)],
      ["장    소", m.place.trim() || "○○"],
      ["출    석", seats ? `재적 ${seats}명 중 ${present}명 출석` : "재적 ○명 중 ○명 출석"],
    ]),
    { t: "subheading", text: "의결 결과" },
    table(
      ["번호", "안건", "찬성", "반대", "기권", "결과"],
      list.map((it, i) => {
        // 개의 정족수를 못 채웠거나 숫자가 맞지 않으면 결과 칸을 비운다 — 점검과 같은 판단(meetingOpened·itemOutcome)
        const r = meetingOpened(m) ? itemOutcome(it, seats, present) : null;
        return [cell(i + 1, { align: "center" }), it.title.trim() || "○○", mark(it.yes), mark(it.no), mark(it.abstain), cell(r ? outcomeLabel(r) : "",{ align: "center", bold: true })];
      }),
      [8, 44, 11, 11, 11, 15],
    ),
    ...end,
  ];
}

/** 봉사장학금 수령자 명단 — 동의한 사람만, 이름 한 글자 *, 세칙이 정한 다섯 칸만 (그 밖의 정보는 적지 않는다) */
export function scholarBlocks(s: ScholarInput, org = ""): Block[] {
  const unit = s.org.trim() || org.trim();
  const listed = scholarListed(s);
  const term = s.term.trim() || "20○○학년도 ○학기";
  return [
    masthead(unit),
    { t: "title", text: "봉사장학금 수령자 명단 공개" },
    { t: "para", text: `「봉사장학금 수령자 공개 세칙」 제3조에 따라 ${unit || "○○ 학생회"} ${term} 봉사장학금 수령자 명단을 아래와 같이 공개합니다.` },
    { t: "gap" },
    labelTable([
      ["장학금 지급일", s.paid ? dotDate(s.paid) : blankDate],
      ["공개 대상", `공개에 동의한 ${listed.length}명`],
    ]),
    { t: "gap" },
    table(
      ["번호", "성명", "학과", "입학연도", "직책", s.unit === "%" ? "등록금 대비 지급 비율" : "수령액"],
      (listed.length ? listed : [null]).map((r, i) => [
        cell(i + 1, { align: "center" }),
        cell(r ? maskName(r.name) : "○*○", { align: "center" }),
        cell(r ? scrubDigits(r.dept) : "○○학과", { align: "center" }),
        cell(r ? entryYear(r.year) : "", { align: "center" }),
        cell(r ? scrubDigits(r.role) : "○○", { align: "center" }),
        cell(r?.amount ? scholarAmount(r.amount, s.unit) : "", { align: "right" }),
      ]),
      [8, 14, 22, 13, 23, 20],
    ),
    { t: "para", text: `※ 명단 공개에 동의하지 않은 임원: ${scholarRefused(s)}명` },
    { t: "gap" },
    { t: "para", text: s.posted ? dotDate(s.posted) : blankDate, align: "center" },
    { t: "gap" },
    { t: "para", text: withSchool(s.head.trim() || headOf(unit) || "○○ 학생회장"), align: "center", big: true },
  ];
}

/** 결의서 — 총회 자료 결의서 꼴: 기구·직책 → 이름·학과·학번 표 → 약력 → 결의 내용 → 날짜·결의자 서명. 학번은 손으로 */
export function pledgeBlocks(p: PledgeInput, org = ""): Block[] {
  const unit = p.org.trim() || org.trim();
  const history = p.history
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .join("\n");
  return [
    masthead(unit),
    { t: "title", text: "결 의 서" },
    { t: "para", text: [unit, p.role.trim() || "○○"].filter(Boolean).join(" "), align: "center", bold: true },
    { t: "gap" },
    labelTable([
      ["이    름", p.name.trim()],
      ["학    과", p.dept.trim()],
      ["학    번", ""],
      ["약    력", cell(history, { lines: 5 })],
      ["결의 내용", cell(p.body.trim(), { lines: 14 })],
    ]),
    ...signOff("위와 같이 결의합니다.", `결의자 : ${p.name.trim() || "[이름]"}`).map((b) =>
      b.t === "para" && b.text === blankDate && p.date ? { ...b, text: dotDate(p.date) } : b,
    ),
  ];
}

/** '3' · '3학년' · '3 학년' → '3학년' (빈 값은 그대로) */
export const gradeOf = (g: string) => (g.trim() ? `${g.replace(/\s*학년\s*$/, "").trim()}학년` : "");

/** 회의록 — 한 쪽에 들어가게 촘촘히: 회의 정보는 네 칸 표(일시·장소, 참석·작성자를 한 줄씩), 안건 줄은 내용만큼, 확인 서명은 맨 아래 */
export function minutesBlocks(m: Minutes, org = ""): Block[] {
  const label = (text: string) => cell(text, { bold: true, align: "center", shade: true });
  const info = table(
    [],
    [
      [label("회의명"), cell(m.title || "○○ 회의", { span: 3 })],
      [label("일    시"), m.held_on ? dotDate(m.held_on) : blankDate, label("장    소"), m.place || "-"],
      [label("참    석"), m.attendees ? `${m.attendees}명` : "-", label("작 성 자"), "[직책] [이름]        (서명)"],
    ],
    [14, 36, 14, 36],
  );
  const blocks: Block[] = [
    masthead(org),
    { t: "title", text: "회 의 록" },
    info,
    { t: "subheading", text: "1. 안건" },
    table(
      ["번호", "안건", "논의 내용", "결과"],
      m.agenda.map((a, i) => [cell(i + 1, { align: "center" }), a.title, a.discussion, cell(a.result, { align: "center" })]),
      [6, 24, 60, 10],
    ),
  ];
  let n = 1;
  if (m.decisions.length)
    blocks.push({ t: "subheading", text: `${++n}. 결정사항` }, { t: "para", text: m.decisions.map((d) => `- ${d}`).join("\n") });
  if (m.todos.length) {
    blocks.push(
      { t: "subheading", text: `${++n}. 할 일` },
      table(
        ["할 일", "담당", "기한"],
        m.todos.map((t) => [t.task, cell(t.owner || "-", { align: "center" }), cell(t.due ? dotDate(t.due) : "-", { align: "center" })]),
        [60, 20, 20],
      ),
    );
  }
  if (m.next_agenda.length)
    blocks.push({ t: "subheading", text: `${++n}. 다음 회의 안건` }, { t: "para", text: m.next_agenda.map((a) => `- ${a}`).join("\n") });
  const sign: Block = { t: "para", text: "확인자 : [직책] [이름]                    (서명)", align: "right" };
  return [...blocks, fillGap(blocks, [sign]), sign];
}

/* ---------------------------------------------------------------- 기획 도우미 사업계획서 */
// 학생회 총회 자료(한컴 양식) 꼴: 표지 → - 목차 - → Ⅰ. 기구표 → Ⅱ. 사업 계획서 → Ⅲ. 예산운영 계획서.
// 표지·목차에는 쪽 번호를 달지 않고 Ⅰ. 기구표가 1쪽. 큰 장과 '2. 세부 …'는 새 쪽에서 시작한다(총회 자료가 그렇게 나눈다).

export type PlanDocReq = { org: string; title: string; meeting?: string; meeting_date?: string | null; start?: string; term?: string };

/** 3~8월 1학기, 9~2월 2학기(1·2월은 전년도 2학기) — 서버 build._semester와 같다 */
export function semesterOf(iso: string): { year: number; term: 1 | 2 } {
  const [y, m] = iso.split("-").map(Number);
  if (m >= 3 && m <= 8) return { year: y, term: 1 };
  return { year: m >= 9 ? y : y - 1, term: 2 };
}

/** 회의 이름을 총회 공고 꼴로: '2학기 6차 정기총회' → '2026년도 2학기 6차 중앙 정기총회'. 비었으면 '2026년도 2학기' */
export function meetingTitle(meeting: string, dateIso: string): string {
  const { year, term } = semesterOf(dateIso);
  let m = meeting.replace(/\s+/g, " ").trim().replace(/(정기|임시)\s+총회/, "$1총회");
  if (!m) return `${year}년도 ${term}학기`;
  if (!/중앙|대의원/.test(m)) m = m.replace(/(\d+차)\s*(정기|임시)총회/, "$1 중앙 $2총회");
  if (/\d{4}|\d{2}\s*년/.test(m)) return m; // 연도를 이미 적었으면('2026년도', '26년') 그대로
  const said = m.match(/^([12])\s*학기/);
  if (!said) return `${year}년도 ${term}학기 ${m}`;
  // 적은 학기가 날짜의 학기와 다르면 가까운 쪽 연도로: 2월에 '1학기' → 그해 1학기, 9월 이후 '1학기' → 다음 해
  const [y, mon] = dateIso.split("-").map(Number);
  const sayYear = said[1] === "1" ? (mon >= 9 ? y + 1 : y) : mon <= 2 ? y - 1 : y;
  return `${sayYear}년도 ${m}`;
}

/** 내려받는 파일 이름 — 총회 자료 파일처럼 '연도 회의 기구 사업명 사업계획서'. 길면(56자) 회의·기구부터 빼서 사업명·'사업계획서'는 남긴다 */
export function planFileName(req: PlanDocReq): string {
  const when = meetingTitle(req.meeting ?? "", req.meeting_date || req.start || todayIso()).replace(/^(\d{4})년도 /, "$1 ");
  const year = when.match(/^\d{4}/)?.[0] ?? "";
  const title = req.title.trim();
  const tries = [[when, req.org.trim(), title], [when, title], [year, title], [title]];
  const names = tries.map((t) => [...t, "사업계획서"].filter(Boolean).join(" "));
  return names.find((n) => [...n].length <= 56) ?? names[names.length - 1];
}

const todayIso = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" });
const coverDate = officialDate;
/** 표지 문서 이름 — 26pt 한 줄(19자)에 들면 한 줄, 넘치면 사업명과 '사업안 및 예산안'을 나눠 사업명이 중간에서 끊기지 않게 */
export function coverTitle(title: string): string[] {
  const one = `「${title.trim()}」 사업안 및 예산안`;
  return [...one].length <= 19 ? [one] : [`「${title.trim()}」`, "사업안 및 예산안"];
}

// 어림 높이(roughHeight)는 표 글을 11pt 줄로 세는데 총회 자료 꼴 표 글은 10pt라 이미 넉넉하다 — 더 키우면 목차 쪽이 한 쪽씩 밀린다(교차 리뷰 72개 모의 기획서)
const heightOf = (blocks: Block[]) => roughHeight(blocks);
const pagesOf = (blocks: Block[]) => Math.max(1, Math.ceil(heightOf(blocks) / PAGE_BODY));

/** 이름 칸 + 내용 칸 표(머리 없음, 첫 칸 굵게)인지 — 너비를 문서 전체에서 같게 맞춘다 */
const isLabelTable = (b: Block): b is TableBlock => b.t === "table" && !b.header.length && b.widths.length === 2 && b.rows.every((r) => r.length === 2 && !!r[0].bold);

/** 총회 자료 꼴로 그린 표의 높이(twip) — docx.ts와 같은 잰 값(ASM)으로 센다. 칸 안 표도 센다 */
function asmTableHeight(t: TableBlock, width: number): number {
  const cols = t.widths.map((w) => (w / (t.widths.reduce((a, b) => a + b, 0) || 1)) * width);
  const rowOf = (row: Cell[], min: number) => {
    let col = 0;
    let tallest = min;
    for (const c of row) {
      const w = cols.slice(col, col + (c.span ?? 1)).reduce((a, b) => a + b, 0);
      col += c.span ?? 1;
      const inner = c.table ? asmTableHeight(c.table, w - 240) + 200 + 20 : wrapLines(c.text, w - 280) * ASM.line + ASM.pad;
      tallest = Math.max(tallest, inner);
    }
    return tallest;
  };
  const min = width < CONTENT_WIDTH * 0.9 ? ASM.innerRow : ASM.rowMin;
  return (t.header.length ? rowOf(t.header.map((h) => cell(h)), min) : 0) + t.rows.reduce((h, r) => h + rowOf(r, min), 0);
}

/** 세부 사업 계획서: 사업명을 표 첫 줄(회색, 가운데)로 올리고 이름 칸을 회색으로, 남는 자리는 '사업내용' 칸을 늘려 쪽 끝까지 채운다(표본 꼴).
 *  넘치면 늘리지 않는다 — 긴 글 줄은 Word에서 쪽을 넘겨 이어진다 */
function detailPage(seg: Block[]): Block[] {
  const i = seg.findIndex((b, k) => b.t === "para" && seg[k + 1]?.t === "table" && !(seg[k + 1] as { header: string[] }).header.length);
  if (i < 0) return seg;
  const title = seg[i] as Extract<Block, { t: "para" }>;
  const src = seg[i + 1] as Extract<Block, { t: "table" }>;
  const rows: Cell[][] = [
    [cell(title.text, { span: 2, shade: true, align: "center", bold: true })],
    ...src.rows.map(([label, ...rest]) => [{ ...label, shade: true, bold: true, align: "center" as const }, ...rest]),
  ];
  const merged = { ...src, widths: [ASM.labelPct, 100 - ASM.labelPct], rows };
  const head = seg.slice(0, i);
  // 머리('2. 세부 사업 계획서' 15pt + 아래 여백) + 표
  const used = head.length * 650 + asmTableHeight(merged, CONTENT_WIDTH);
  const left = PAGE_BODY - used - ASM.line * 3; // 세 줄은 Word·한글과 어림의 차이 여유
  const k = rows.findIndex((r) => r[0].text === "사업내용");
  if (k > 0 && left > ASM.line) {
    const body = rows[k][1];
    const want = wrapLines(body.text, CONTENT_WIDTH * (1 - ASM.labelPct / 100) - 280) * ASM.line + ASM.pad + left;
    // docx 행 높이 = lines × 330 + 160 (blocks.LINE) — 원하는 높이가 되는 줄 수
    rows[k] = [rows[k][0], { ...body, lines: Math.floor((want - 160) / 330) }];
  }
  return [...head, merged, ...seg.slice(i + 2)];
}

/** 서버 블록(Ⅱ. 사업 계획서 …) 앞에 표지·목차·기구표 자리를 붙이고, 장마다 쪽을 나눈다. today는 테스트용 */
export function planDocBlocks(req: PlanDocReq, blocks: Block[], today = todayIso()): Block[] {
  const org = req.org.trim() || "○○ 학생회";
  const at = (pred: (b: Block) => boolean) => blocks.findIndex(pred);
  const isSub = (prefix: string) => (b: Block) => b.t === "subheading" && b.text.startsWith(prefix);
  const cuts = [at(isSub("2. 세부 사업")), at((b) => b.t === "heading" && b.text.startsWith("Ⅲ")), at(isSub("2. 세부 예산"))];
  // 서버가 옛 모양(나눌 곳이 없음)이면 나누지 않고 한 덩어리로 둔다
  const marks = cuts.every((c) => c > 0) && cuts[0] < cuts[1] && cuts[1] < cuts[2] ? cuts : [];
  const raw = [0, ...marks, blocks.length].slice(0, -1).map((from, k, all) => blocks.slice(from, k + 1 < all.length ? all[k + 1] : blocks.length));
  const even = (seg: Block[]) => seg.map((b) => (isLabelTable(b) ? { ...b, widths: [ASM.labelPct, 100 - ASM.labelPct] } : b));
  const segs = (marks.length ? raw.map((seg, k) => (k === 1 ? detailPage(seg) : seg)) : raw).map(even);

  const orgChart: Block[] = [
    { t: "heading", text: "Ⅰ. 기구표" },
    { ...table([], [[cell("기구표(조직도)를 여기에 넣어 주세요.", { align: "center", lines: 30 })]], [100]) },
  ];
  // 쪽 번호: 기구표 1쪽, Ⅱ는 2쪽부터. 뒤쪽은 앞 덩어리 높이로 어림한다(넘칠 만하면 한 쪽 더 센다)
  const items: TocItem[] = [{ text: "Ⅰ. 기구표", level: 1, page: 1 }];
  if (marks.length) {
    const [p2, p3] = [2, 2 + pagesOf(segs[0])];
    const p4 = p3 + pagesOf(segs[1]);
    const p5 = p4 + pagesOf(segs[2]);
    items.push(
      { text: "Ⅱ. 사업 계획서", level: 1, page: p2 },
      { text: "1. 전체 사업 계획서", level: 2, page: p2 },
      { text: "2. 세부 사업 계획서", level: 2, page: p3 },
      { text: "Ⅲ. 예산운영 계획서", level: 1, page: p4 },
      { text: "1. 전체 예산 계획서", level: 2, page: p4 },
      { text: "2. 세부 예산 계획서", level: 2, page: p5 },
    );
  } else {
    items.push({ text: "Ⅱ. 사업 계획서", level: 1, page: 2 });
  }

  const meeting = meetingTitle(req.meeting ?? "", req.meeting_date || req.start || today);
  return [
    {
      t: "cover",
      org,
      lines: [meeting, ...coverTitle(req.title)],
      signer: [req.term?.trim(), org].filter(Boolean).join(" "),
      date: coverDate(today),
    },
    { t: "pagebreak" },
    { t: "toc", items },
    { t: "section" },
    ...orgChart,
    { t: "pagebreak" },
    ...segs.flatMap((seg, k) => (k ? [{ t: "pagebreak" } satisfies Block, ...seg] : seg)),
  ];
}
