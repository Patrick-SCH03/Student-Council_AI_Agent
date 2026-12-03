// 문서 블록 — 복사용 글과 Word 파일이 같은 구조에서 나온다 (기획 도우미는 서버 api/app/plan/build.py to_blocks와 같은 모양).
// 네트워크·DOM 없음 — 단위 테스트가 바로 불러 쓴다.

/** distribute: 칸 너비에 글자를 고르게 벌린다 (공문의 수 신 자·제 목 칸) */
export type Align = "left" | "center" | "right" | "distribute";
/** lines: 손으로 채울 칸의 최소 높이(줄 수) — Word에서만 쓰고 복사용 글은 무시한다. shade: 이름 칸 음영 */
export type Cell = { text: string; bold?: boolean; align?: Align; span?: number; table?: TableBlock | null; lines?: number; shade?: boolean };
/** rowLines: 본문 줄마다 최소 높이(줄 수) — 서명 받을 줄처럼 넉넉해야 할 때.
 *  plain: 선 없는 정렬용 표(공문 머리·끝 칸) — sep는 복사용 글에서 칸을 잇는 문자 */
export type TableBlock = { t: "table"; widths: number[]; header: string[]; rows: Cell[][]; rowLines?: number; plain?: boolean; sep?: string };
export type Block =
  /** 문서 머리: 인하대 마크 + 기관명(가운데 크게) */
  | { t: "masthead"; org: string }
  | { t: "title"; text: string }
  | { t: "heading" | "subheading"; text: string }
  /** big: 발신 명의처럼 크게 가운데. hang: '1. ' 뒤로 둘째 줄을 들여 맞춘다 */
  | { t: "para"; text: string; bold?: boolean; align?: Align; small?: boolean; big?: boolean; hang?: boolean }
  | { t: "gap"; lines?: number }
  | { t: "rule" }
  /** 총회 자료 표지(한 쪽): 인 하 대 학 교 / 기구 — 아래쪽에 회의·문서 이름, 명의, 날짜 */
  | { t: "cover"; org: string; lines: string[]; signer: string; date: string }
  /** - 목차 - : level 1은 Ⅰ·Ⅱ, level 2는 1.·2. — page는 쪽 번호(본문 첫 쪽이 1) */
  | { t: "toc"; items: TocItem[] }
  /** 다음 쪽에서 시작 */
  | { t: "pagebreak" }
  /** 여기서부터 쪽 번호를 1로 다시 센다(앞쪽 표지·목차에는 번호를 달지 않는다) */
  | { t: "section" }
  /** 사령(辭令) — 총학생회 인사명령 꼴: 쪽마다 겹줄 테두리 안에 '辭 令', 사람 줄, 날짜, 명의. pages는 쪽마다의 사람들 */
  | { t: "order"; title: string; pages: OrderRow[][]; date: string; signer: string }
  | LetterBlock
  | TableBlock;

/** 공문(기안문) 한 통 — 행정업무규정 시행규칙 별지 제1호서식과 인하대학교 총학생회 발신공문(한컴)의 칸 배치를 그대로 따른다.
 *  머리(마크·기관명) → 수신자·(경유)·참조·제목 → 가는 줄 → 본문(1. 가. 1) …) → 붙임 … 끝. → (쪽 아래) 발신 명의 → 회색 띠
 *  → 기안자·검토자·결재권자 → 협조자 → 시행·접수 → 우·주소 / 홈페이지 → 전화·전송 / 전자우편 / 공개 구분.
 *  fill: 발신 명의를 쪽 아래로 내리는 빈 높이(twip) — letterFill이 어림한다 */
export type LetterBlock = {
  t: "letter";
  org: string;
  to: string;
  via: string;
  cc: string;
  title: string;
  paragraphs: string[];
  attachments: string[];
  sender: string;
  /** 수신자가 여럿이면 머리에 '수신자 참조', 발신 명의 아래에 이 목록 */
  recipients: string[];
  signers: { title: string; name: string }[];
  coop: string;
  issue: string;
  receipt: string;
  post: string;
  address: string;
  web: string;
  tel: string;
  fax: string;
  email: string;
  open: string;
  fill: number;
};

export type TocItem = { text: string; level: 1 | 2; page: number };
/** 사령 한 사람: 학과 | 학년 | 성명 | 앞 표시(任 命) | 직책 | 뒤 표시(辭意受理 / 사의수리) */
export type OrderRow = { dept: string; grade: string; name: string; pre: string; role: string; post: string };

/** 공문서 날짜 꼴 '2026. 9. 2.' — 행정업무규정처럼 마침표로 끝내고 0을 붙이지 않는다. 빈 값은 손으로 쓸 자리 */
export function officialDate(iso: string): string {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(iso || "");
  return m ? `${m[1]}. ${Number(m[2])}. ${Number(m[3])}.` : "20    .     .     .";
}

/** 총회 자료 꼴(사업계획서) 표 글의 잰 값 — docx.ts가 그리고 forms.ts가 쪽 채움을 어림할 때 같은 값을 쓴다.
 *  10pt 글 줄 높이 1.4배(280), 칸 위아래 여백 합 140, 줄 최소 높이 1.05cm, 안쪽 표 줄 0.8cm, 글자 한 자 평균 너비(한글·숫자 섞임) */
export const ASM = { line: 280, pad: 140, rowMin: 600, innerRow: 454, charTwips: 190, labelPct: 19 } as const;
/** A4 본문 너비(twip) — 여백 왼쪽 2cm·오른쪽 1.5cm (docx.ts MARGIN과 같다) */
export const CONTENT_WIDTH = 11906 - 1134 - 851;

/** 공문 꼴 잰 값(twip·반 포인트) — 총학생회 발신공문 PDF에서 잼: 본문 명조 12pt·줄 22pt, 머리 칸 줄 20pt, 발신 명의 20pt,
 *  끝 칸 9pt 고딕·줄 17pt, 회색 띠 6pt. char: 12pt 글 한 자 평균 너비(한글·숫자 섞임 — 넉넉히) */
export const LETTER = {
  body: 24,
  line: 440,
  headLine: 400,
  sender: 40,
  foot: 18,
  footLine: 340,
  char: 235,
  /** 단계마다 들여 쓰는 너비 — 한글 한 자 */
  step: 240,
  mast: 1250,
  label: 820,
  colon: 300,
} as const;

/** 공문 본문 줄의 단계 — 1. → 가. → 1) → 가) → (1) → (가) (행정업무운영 편람의 항목 순서). 글머리가 없으면 -1 */
export function outlineLevel(line: string): number {
  const s = line.trim();
  if (DATE_START.test(s)) return -1; // '5. 8.(금) 14:00'은 날짜이지 항목이 아니다
  if (/^\d{1,2}\.\s/.test(s)) return 0;
  if (new RegExp(`^${HANGUL_SEQ}\\.\\s`).test(s)) return 1;
  if (/^\d{1,2}\)\s/.test(s)) return 2;
  if (new RegExp(`^${HANGUL_SEQ}\\)\\s`).test(s)) return 3;
  if (/^\(\d{1,2}\)\s/.test(s)) return 4;
  if (new RegExp(`^\\(${HANGUL_SEQ}\\)\\s`).test(s)) return 5;
  return -1;
}

/** 항목 글머리로 쓰는 한글 순서(가·나·다 …) — '네. '·'끝. '은 글머리가 아니다 */
export const HANGUL_SEQ = "[가나다라마바사아자차카타파하]";
/** 날짜로 시작하는 줄('12. 17.(목)') */
export const DATE_START = /^\d{1,2}\.\s*\d{1,2}\./;

/** '- 아 래 -'·'-다음-' 같은 가운데 줄 */
export const isNoticeLine = (line: string) => /^[-–]\s*(아\s*래|다\s*음)\s*[-–]$/.test(line.trim());

/** 공문 한 쪽에서 발신 명의 위에 둘 빈 높이(twip). 본문이 길면 0 — 넘치느니 붙여 쓴다(두 줄 여유) */
export function letterFill(b: Omit<LetterBlock, "fill">): number {
  const per = (width: number) => Math.max(8, Math.floor(width / LETTER.char));
  const lines = (text: string, width: number) => Math.max(1, Math.ceil([...text].length / per(width)));
  const valueWidth = CONTENT_WIDTH - LETTER.label - LETTER.colon;
  let h = LETTER.mast + 200;
  h += [b.to || " ", "", b.cc, b.title || " "].reduce((n, v) => n + lines(v, valueWidth) * LETTER.headLine, 0) + 200;
  for (const p of b.paragraphs) {
    // 줄마다 그 단계의 들여쓰기만큼 좁아진다 (글머리 없는 줄은 바로 위 항목의 폭) — docx.ts outlineParas와 같은 규칙
    let level = 0;
    for (const raw of p.split("\n")) {
      if (!raw.trim()) {
        h += LETTER.line / 2;
        continue;
      }
      const lv = outlineLevel(raw);
      if (lv >= 0) level = lv;
      h += lines(raw, CONTENT_WIDTH - LETTER.step * (level + 2)) * LETTER.line;
    }
  }
  if (b.attachments.length) h += LETTER.line + b.attachments.reduce((n, a) => n + lines(a, CONTENT_WIDTH - 1400) * LETTER.line, 0);
  // 발신 명의: 20pt에 자간까지 한 자 약 430twip — 길면 두 줄
  const senderPer = Math.max(8, Math.floor(CONTENT_WIDTH / 430));
  h += 600 + Math.ceil([...b.sender].length / senderPer) * LETTER.sender * 14 + 300;
  if (b.recipients.length) h += lines(b.recipients.join(", "), CONTENT_WIDTH - 1000) * LETTER.line;
  // 회색 띠(앞 80·선 120·뒤 220) + 끝 칸(주소·전자우편 줄은 길면 늘어난다, 9pt 한 자 약 180twip)
  const footPer = Math.floor(CONTENT_WIDTH / 180);
  const footRows = 3 + Math.ceil(([...`우 ${b.post} ${b.address}`].length + 6 + [...b.web].length) / footPer) + Math.ceil(([...`${b.tel}${b.fax}${b.email}`].length + 24) / footPer);
  h += 460 + footRows * LETTER.footLine + 120;
  return Math.max(0, PAGE_BODY - h - 2 * LETTER.line);
}

/** 칸 너비(twip)에 글이 몇 줄로 놓이는지 — 빈 줄은 반 줄 */
export function wrapLines(text: string, width: number, charTwips: number = ASM.charTwips): number {
  const per = Math.max(4, Math.floor(width / charTwips));
  return text.split("\n").reduce((n, line) => n + (line.trim() ? Math.ceil([...line].length / per) : 0.5), 0);
}

export const cell = (text: string | number = "", o: Omit<Cell, "text"> = {}): Cell => ({ text: String(text), ...o });

/** 칸은 문자열이나 Cell. 너비는 비율(합이 100이 아니어도 된다) */
export function table(header: string[], rows: (string | number | Cell)[][], widths: number[]): TableBlock {
  return { t: "table", widths, header, rows: rows.map((r) => r.map((c) => (typeof c === "object" ? c : cell(c)))) };
}

/** 왼쪽 칸 이름 + 오른쪽 내용 (양식의 '시기 | …' 같은 표) */
export function labelTable(rows: [string, string | Cell][], labelWidth = 18): TableBlock {
  return table(
    [],
    rows.map(([label, value]) => [cell(label, { bold: true, align: "center", shade: true }), typeof value === "object" ? value : cell(value)]),
    [labelWidth, 100 - labelWidth],
  );
}

/** 선 없는 '이름  내용' 줄들 — 이름 칸은 글자를 고르게 벌려 콜론 없이도 줄이 맞는다. 복사용 글은 '이름 : 내용' */
export function fields(rows: [string, string][], labelWidth = 14): TableBlock {
  return {
    ...table([], rows.map(([label, value]) => [cell(label, { align: "distribute" }), cell(value)]), [labelWidth, 100 - labelWidth]),
    plain: true,
    sep: " : ",
  };
}

/** 블록 → 복사용 글. 표는 칸을 ' | '로 잇고 안쪽 표는 들여 쓴다 (서버 render_text와 같은 규칙) */
export function blocksText(blocks: Block[]): string {
  const cellText = (c: Cell) => c.text.replaceAll("\n", " / ");
  const tableLines = (t: TableBlock, indent = ""): string[] => {
    const out = t.header.length ? [indent + t.header.join(" | ")] : [];
    for (const row of t.rows) {
      out.push(
        indent +
          row
            .filter((c) => !c.table && (!t.plain || c.text.trim()))
            .map(cellText)
            .join(t.sep ?? " | "),
      );
      for (const c of row) if (c.table) out.push(...tableLines(c.table, indent + "    "));
    }
    return out;
  };
  const out: string[] = [];
  for (const b of blocks) {
    if (b.t === "table") out.push(...tableLines(b));
    else if (b.t === "masthead") out.push(b.org);
    else if (b.t === "gap") out.push("");
    else if (b.t === "rule") out.push("─".repeat(30));
    else if (b.t === "cover") out.push("인하대학교", b.org, "", ...b.lines, "", b.signer, b.date);
    else if (b.t === "toc") out.push("", "- 목차 -", ...b.items.map((i) => `${i.level === 2 ? "   " : ""}${i.text}  ${i.page}p`));
    else if (b.t === "order")
      out.push(
        b.title,
        "",
        // 글에서는 처분을 한글로 맨 뒤에 (화면 공고문 appointText와 같은 순서)
        ...b.pages
          .flat()
          .map((r) => [r.dept, r.grade, r.name, r.role.replaceAll("\n", " "), r.post ? r.post.split("\n").at(-1) : r.pre === "任命" ? "임명" : r.pre].filter(Boolean).join("  ")),
        "",
        b.date,
        b.signer,
      );
    else if (b.t === "letter") out.push(...letterText(b));
    else if (b.t === "pagebreak" || b.t === "section") out.push("");
    else {
      if (b.t === "heading" && out.length) out.push("");
      out.push(b.text);
    }
  }
  return out.join("\n");
}

/** 공문 → 복사용 글 (메일·메신저에 붙여도 칸 순서가 기안문과 같다) */
function letterText(b: LetterBlock): string[] {
  const join = (...parts: string[]) => parts.filter((p) => p.trim()).join("  ");
  const out = [b.org, "", `수신자 : ${b.to}`, b.via ? `(경유) ${b.via}` : "(경유)", ...(b.cc ? [`참  조 : ${b.cc}`] : []), `제  목 : ${b.title}`, ""];
  for (const p of b.paragraphs) out.push(p);
  if (b.attachments.length) out.push("", `붙임  ${b.attachments.join("\n      ")}`);
  out.push("", b.sender);
  if (b.recipients.length) out.push(`수신자  ${b.recipients.join(", ")}`);
  out.push(
    "─".repeat(30),
    b.signers.map((s) => join(s.title, s.name)).join("    "),
    join("협조자", b.coop),
    `${join("시행", b.issue)}    ${join("접수", b.receipt)}`,
  );
  // 연락처는 적은 것만 — 빈 칸 이름만 남은 줄은 글에서 보기 흉하다 (Word 파일은 칸 이름을 그대로 둔다)
  const where = [join(b.post, b.address) && join("우", b.post, b.address), b.web].filter(Boolean).join("  / ");
  if (where) out.push(where);
  out.push([join(b.tel && `전화 ${b.tel}`, b.fax && `전송 ${b.fax}`), b.email, b.open].filter(Boolean).join("  / "));
  return out;
}

/** A4 본문 높이(twip, 위 3cm·아래 2cm 여백)와 블록의 대략 높이 — 서명·시행 칸을 쪽 아래로 내릴 빈 줄 수를 정할 때만 쓴다.
 *  넘치면 안 되므로 글자 수는 한 줄 42자로 넉넉히 센다(실제 약 45자). */
export const PAGE_BODY = 14000;
export const LINE = 330; // 11pt 한 줄 + 줄 간격 (Word 렌더러 docx.ts도 이 값을 쓴다)
export const ROW_MIN = 454; // 0.8cm — 표 한 줄의 최소 높이

const textLines = (text: string, perLine = 42) =>
  text.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil([...line].length / perLine)), 0);

export function roughHeight(blocks: Block[]): number {
  let h = 0;
  for (const b of blocks) {
    if (b.t === "masthead") h += 1500;
    else if (b.t === "title") h += 1350;
    else if (b.t === "heading") h += 850;
    else if (b.t === "subheading") h += 650;
    else if (b.t === "rule") h += 330;
    else if (b.t === "cover" || b.t === "toc") h += PAGE_BODY;
    else if (b.t === "order") h += PAGE_BODY * b.pages.length;
    else if (b.t === "letter") h += PAGE_BODY - b.fill;
    else if (b.t === "gap") h += LINE * (b.lines ?? 1);
    else if (b.t === "para") h += textLines(b.text) * (b.small ? 270 : b.big ? 480 : LINE) + (b.big ? 400 : 100);
    else if (b.t === "table") {
      const sum = b.widths.reduce((x, y) => x + y, 0) || 1;
      h += (b.plain ? 60 : 160) + (b.header.length ? ROW_MIN : 0);
      for (const row of b.rows) {
        let col = 0;
        const pad = b.plain ? 40 : 160;
        let tallest = Math.max(b.rowLines ?? 1, 1) * LINE + pad;
        for (const c of row) {
          const share = b.widths.slice(col, col + (c.span ?? 1)).reduce((x, y) => x + y, 0) / sum;
          col += c.span ?? 1;
          const inner = c.table ? roughHeight([c.table]) : textLines(c.text, Math.max(4, Math.floor(42 * share))) * LINE + pad;
          tallest = Math.max(tallest, inner, (c.lines ?? 1) * LINE + pad, b.plain ? 0 : ROW_MIN);
        }
        h += tallest;
      }
    }
  }
  return h;
}

/** 앞뒤 블록이 한 쪽에 들어가면 남는 만큼(두 줄 여유) 빈 줄을 넣어 뒤 블록(서명·시행 칸)을 쪽 아래로 보낸다. 자리가 없으면 0줄 */
export function fillGap(before: Block[], after: Block[]): Block {
  const left = PAGE_BODY - roughHeight(before) - roughHeight(after);
  return { t: "gap", lines: Math.max(0, Math.floor(left / LINE) - 2) }; // 두 줄은 Word와 미리보기 차이의 여유
}
