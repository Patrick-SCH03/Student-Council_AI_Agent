// 블록 → Word(.docx). 총대의원회 작성 안내대로 맑은 고딕 11pt, A4. 브라우저 안에서 만들어 바로 내려받는다(서버로 보내지 않음).
// 공문서 꼴: 여백 위 3cm·왼쪽 2cm·오른쪽·아래 1.5cm, 첫 쪽 머리에 인하대 마크와 기관명, 쪽 번호 '- 1 -' (머리글 없음).
// 표는 바깥 굵은 선·안쪽 가는 검은 선, 머리·이름 칸 음영, 줄 최소 높이를 두어 손으로 채울 칸이 A4에서 비어 보이지 않게 한다.
// 여러 줄 글은 양쪽 정렬, '1) ·※ ·- ' 목록은 둘째 줄을 글머리 뒤로 들여 맞춘다 (행정 문서 꼴).

import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  LineRuleType,
  HeightRule,
  ImageRun,
  Packer,
  PageBreak,
  PageNumber,
  Paragraph,
  SectionType,
  ShadingType,
  Tab,
  TabStopType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  VerticalAlign,
  WidthType,
} from "docx";

import {
  type Align,
  ASM,
  type Block,
  type Cell,
  LETTER,
  LINE as LINE_TWIPS,
  type LetterBlock,
  type OrderRow,
  ROW_MIN,
  type TableBlock,
  type TocItem,
  DATE_START,
  HANGUL_SEQ,
  isNoticeLine,
  outlineLevel,
} from "./blocks.ts";

/** preset 'assembly': 총회 자료(사업계획서) 꼴 — 컴퓨터공학과 학생회 2025-2 상임위원회 자료(한컴)에서 잰 글자 크기·정렬을 따른다.
 *  큰 제목 18pt 굵게(밑줄 없음) · '1.' 제목 15pt 보통(들여 씀) · '1)' 제목 15pt 굵게 · 표 머리 13pt 굵게·회색 · 표 본문 10pt 가운데 · 이름 칸 11pt 굵게·회색 */
export type DocOptions = { emblem?: Uint8Array; preset?: "assembly" };

const FONT = "맑은 고딕";
/** 사령(辭令)은 총학생회 인사명령처럼 명조 본문 + 붓글씨 제목 — 둘 다 윈도·한글에 기본으로 있는 글꼴 */
const SERIF = "바탕";
const BRUSH = "궁서";
const SIZE = 22; // 반 포인트 단위 — 11pt
const INK = "000000";
const MUTED = "595959";
const ACCENT = "1F3864"; // 머리 띠 — 인하대 마크의 남색과 맞춘다
const HEAD_FILL = "E7E6E6";
const LABEL_FILL = "F2F2F2";

const PAGE = { width: 11906, height: 16838 }; // A4 (twip)
const MARGIN = { top: 1701, bottom: 1134, left: 1134, right: 851, header: 851, footer: 567 };
const CONTENT = PAGE.width - MARGIN.left - MARGIN.right;
/** 줄 높이는 글자 크기의 1.5배로 '고정'한다 — '배수'로 두면 Word가 맑은 고딕의 큰 기본 줄 높이에 곱해 미리보기보다 30%쯤 길어진다 */
const lineFor = (halfPoints: number) => halfPoints * 15;
/** 글자 크기(반 포인트)와 표 꼴. cellLine: 표 칸 안 글의 줄 높이(크기의 배수 ×10) — 칸 여백이 있어 공문서 표처럼 촘촘하고 읽기 좋다 */
type Style = { heading: number; headingRule: boolean; sub: number; subNumbered: boolean; head: number; body: number; label: number; rowMin: number; center: boolean; cellLine: number };
const BASE: Style = { heading: 28, headingRule: true, sub: 24, subNumbered: false, head: SIZE, body: SIZE, label: SIZE, rowMin: ROW_MIN, center: false, cellLine: 13 };
const ASSEMBLY: Style = { heading: 36, headingRule: false, sub: 30, subNumbered: true, head: 26, body: 20, label: 22, rowMin: ASM.rowMin, center: true, cellLine: ASM.line / 20 };
let style: Style = BASE; // blocksToDocument가 문서마다 정한다 (동기 실행이라 겹치지 않는다)

const OUTER = { style: BorderStyle.SINGLE, size: 12, color: INK };
const INNER = { style: BorderStyle.SINGLE, size: 4, color: INK };
const NONE = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };
const GRID = { top: OUTER, bottom: OUTER, left: OUTER, right: OUTER, insideHorizontal: INNER, insideVertical: INNER };
/** 칸 안의 표(예산운영 등)는 바깥 칸과 겹쳐 굵어 보이지 않게 한 단계 가늘게 */
const NESTED_GRID = { ...GRID, top: { ...OUTER, size: 8 }, bottom: { ...OUTER, size: 8 }, left: { ...OUTER, size: 8 }, right: { ...OUTER, size: 8 } };
const NO_GRID = { top: NONE, bottom: NONE, left: NONE, right: NONE, insideHorizontal: NONE, insideVertical: NONE };
type AlignAll = Align | "justify";
const ALIGN = { left: AlignmentType.LEFT, center: AlignmentType.CENTER, right: AlignmentType.RIGHT, distribute: AlignmentType.DISTRIBUTE, justify: AlignmentType.BOTH } as const;

type RunOpts = { bold?: boolean; size?: number; color?: string; spacing?: number; font?: string };

function run(text: string, o: RunOpts = {}): TextRun {
  const font = o.font ?? FONT;
  // 탭은 글자(\t)가 아니라 <w:tab/>로 — 한글(한컴)은 글자 탭을 빈칸으로 읽어 칸이 어긋난다
  const parts = text.split("\t");
  return new TextRun({
    ...(parts.length > 1 ? { children: parts.flatMap((p, i) => (i ? [new Tab(), ...(p ? [p] : [])] : p ? [p] : [])) } : { text }),
    bold: o.bold,
    size: o.size ?? SIZE,
    color: o.color,
    characterSpacing: o.spacing,
    font: { ascii: font, eastAsia: font, hAnsi: font },
  });
}

/** hang: 첫 줄 번호('2. ') 뒤로 둘째 줄부터 들여 맞춘다. lists: 줄마다 글머리('1) ', '※ ', '- ')를 찾아 들여 맞춘다(표 칸의 여러 줄 글) */
type ParaOpts = RunOpts & { align?: AlignAll; before?: number; after?: number; hang?: boolean; lists?: boolean; line?: number; keepNext?: boolean };
const HANG = 300;
/** 글머리: 앞 공백(단계) + '1) ' '1. ' '가. ' '※ ' '- ' '· ' '○ ' */
const BULLET = new RegExp(`^(\\s*)((?:\\d{1,2}|${HANGUL_SEQ})[.)]|[※\\-·○▪•])\\s+`);

function listIndent(line: string, size: number): { text: string; indent?: { left: number; hanging: number } } {
  if (DATE_START.test(line.trim())) return { text: line }; // '12. 17.(목) ~'은 날짜
  const m = BULLET.exec(line);
  if (!m) return { text: line };
  const depth = m[1].length;
  // 글머리 너비: 숫자·기호는 반 자, 한글은 한 자 — 크기(반 포인트) ×10이 한 자 너비(twip)
  const em = size * 10;
  const hanging = Math.round([...m[2]].reduce((w, ch) => w + (/[가-힣※○▪•]/.test(ch) ? em : em * 0.55), 0) + em * 0.35);
  return { text: line.slice(depth), indent: { left: depth * Math.round(em * 0.6) + hanging, hanging } };
}

function paragraphs(text: string, o: ParaOpts = {}): Paragraph[] {
  const size = o.size ?? SIZE;
  const line = o.line ?? lineFor(size);
  return (text || "")
    .split("\n")
    .map((raw, i, all) => {
      const { text: body, indent } = o.lists ? listIndent(raw, size) : { text: raw, indent: undefined };
      const blank = !raw.trim() && all.length > 1;
      return new Paragraph({
        children: blank ? [] : [run(body, o)],
        alignment: ALIGN[o.align ?? "left"],
        indent: o.hang ? { left: HANG, hanging: HANG } : indent,
        keepNext: o.keepNext,
        keepLines: o.keepNext,
        spacing: {
          before: i === 0 ? (o.before ?? 0) : 0,
          after: i === all.length - 1 ? (o.after ?? 0) : 0,
          // 문단 사이 빈 줄은 반 줄만 — 칸이 헐렁해 보이지 않게
          line: blank ? Math.round(line / 2) : line,
          lineRule: LineRuleType.EXACT,
        },
      });
    });
}

const empty = (after = 0) => new Paragraph({ children: [], spacing: { after, line: 240, lineRule: LineRuleType.EXACT } });
/** 칸 안 표 뒤에 Word가 꼭 요구하는 문단 — 보이지 않을 만큼 낮게 */
const tail = () => new Paragraph({ children: [], spacing: { before: 0, after: 0, line: 20, lineRule: LineRuleType.EXACT } });

function twips(widths: number[], total: number): number[] {
  const sum = widths.reduce((a, b) => a + b, 0) || 1;
  return widths.map((w) => Math.round((w / sum) * total));
}

const rowHeight = (lines: number) => Math.max(style.rowMin, Math.round(lines * LINE_TWIPS + 160));

/** 이 줄 수 이하인 표는 쪽을 넘기지 않고 통째로 다음 쪽으로 보낸다 (Word: 마지막 행 빼고 모든 문단에 '다음 문단과 함께').
 *  더 긴 표는 행 단위로만 나뉘고 머리 행이 다음 쪽에 반복된다. */
const KEEP_ROWS = 18;
/** 여러 줄 글(이 글자 수를 넘거나 줄바꿈이 있음)은 왼쪽·양쪽 정렬, 짧은 글은 총회 자료 꼴에서 가운데 */
const isLong = (text: string) => text.includes("\n") || [...text].length > 40;

/** 긴 글 줄(사업내용·기획 의도)은 쪽에서 나뉠 수 있게 — 통째로 넘기면 앞 쪽 아래가 크게 빈다 */
const splittable = (row: Cell[]) => row.some((c) => !c.table && (c.text.split("\n").length > 6 || [...c.text].length > 240));

function tableOf(t: TableBlock, total: number, nested = false): Table {
  const cols = twips(t.widths, total);
  // 나뉘어야 하는 긴 줄이 있으면 표를 통째로 다음 쪽에 붙이지 않는다('다음 문단과 함께'가 나눔을 막는다)
  const keep = t.rows.length + (t.header.length ? 1 : 0) <= KEEP_ROWS && !t.rows.some(splittable);
  const rowMin = nested ? Math.min(style.rowMin, ASM.innerRow) : style.rowMin;
  const cellOf = (c: Cell, i: number, header: boolean, keepNext = false): TableCell => {
    const span = c.span ?? 1;
    const width = cols.slice(i, i + span).reduce((a, b) => a + b, 0);
    const label = !header && !!c.shade;
    // 칸 안 표의 머리는 본문보다 한 단계만 크게 — 13pt 머리가 10pt 칸에 끼면 무거워 보인다
    const size = header ? (nested ? Math.min(style.head, style.body + 2) : style.head) : label ? style.label : style.body;
    const long = isLong(c.text);
    // 총회 자료 꼴: 짧은 칸은 가운데, 여러 줄 글은 왼쪽 (정렬을 정해 둔 칸은 그대로)
    // 총회 자료 꼴은 금액까지 가운데에 둔다(표본 그대로) — 서버 칸은 정렬을 늘 실어 오므로 글 길이로만 정한다
    const base: AlignAll = header ? "center" : style.center && !t.plain && c.align !== "distribute" ? (long ? "left" : "center") : (c.align ?? "left");
    const align: AlignAll = base === "left" && long && !t.plain ? "justify" : base;
    const children: (Paragraph | Table)[] = c.table
      ? [tableOf(c.table, width - 240, true), tail()]
      : paragraphs(c.text, { bold: header || c.bold || label, size, align, line: Math.round(size * (long ? style.cellLine : 13)), keepNext, lists: long && !t.plain });
    const tall = (c.lines ?? 0) > 2;
    return new TableCell({
      children,
      columnSpan: span > 1 ? span : undefined,
      rowSpan: (c.rowSpan ?? 1) > 1 ? c.rowSpan : undefined, // 아래 줄의 이어지는 칸은 docx가 채운다
      width: { size: width, type: WidthType.DXA },
      verticalAlign: (tall && !style.center) || t.plain ? VerticalAlign.TOP : VerticalAlign.CENTER, // 총회 자료 꼴은 늘린 칸도 가운데(표본)
      margins: t.plain
        ? { top: 20, bottom: 20, left: 0, right: 160 }
        : { top: c.table ? 100 : 70, bottom: c.table ? 100 : 70, left: c.table ? 100 : 140, right: c.table ? 100 : 140 },
      shading: header || c.shade ? { type: ShadingType.CLEAR, color: "auto", fill: header ? HEAD_FILL : LABEL_FILL } : undefined,
    });
  };
  const rows: TableRow[] = [];
  if (t.header.length)
    rows.push(
      new TableRow({
        tableHeader: true,
        cantSplit: true,
        height: { value: rowMin, rule: HeightRule.ATLEAST },
        children: t.header.map((h, i) => cellOf({ text: h }, i, true, keep && t.rows.length > 0)),
      }),
    );
  t.rows.forEach((row, r) => {
    const keepNext = keep && r < t.rows.length - 1;
    let col = 0;
    const lines = Math.max(t.rowLines ?? 1, ...row.map((c) => c.lines ?? 1));
    rows.push(
      new TableRow({
        cantSplit: !splittable(row),
        height: t.plain ? undefined : { value: nested ? rowMin : Math.max(rowMin, rowHeight(lines)), rule: HeightRule.ATLEAST },
        children: row.map((c) => {
          const at = c.col ?? col; // 위 줄에서 내려온 합친 칸이 있으면 열 번호를 따로 적어 둔다
          const out = cellOf(c, at, false, keepNext);
          col = at + (c.span ?? 1);
          return out;
        }),
      }),
    );
  });
  return new Table({ rows, width: { size: total, type: WidthType.DXA }, columnWidths: cols, borders: t.plain ? NO_GRID : nested ? NESTED_GRID : GRID });
}

const emblemRun = (data: Uint8Array, px: number) => new ImageRun({ type: "png", data, transformation: { width: px, height: px } });

/** 첫 쪽 머리(모든 문서 같은 꼴): [마크 | 기관명 | 빈칸]으로 기관명이 정확히 가운데 크게 오고, 아래 남색 겹줄 */
function masthead(org: string, emblem?: Uint8Array): (Paragraph | Table)[] {
  const markWidth = 1300;
  const nameWidth = CONTENT - markWidth * 2;
  const cells = [
    new TableCell({
      width: { size: markWidth, type: WidthType.DXA },
      verticalAlign: VerticalAlign.CENTER,
      children: [new Paragraph({ children: emblem ? [emblemRun(emblem, 62)] : [], spacing: { line: 240, lineRule: LineRuleType.AUTO } })],
    }),
    new TableCell({
      width: { size: nameWidth, type: WidthType.DXA },
      verticalAlign: VerticalAlign.CENTER,
      children: paragraphs(org, { bold: true, size: 36, align: "center", spacing: 20 }),
    }),
    new TableCell({ width: { size: markWidth, type: WidthType.DXA }, children: [empty()] }),
  ];
  return [
    new Table({
      rows: [new TableRow({ children: cells })],
      width: { size: CONTENT, type: WidthType.DXA },
      columnWidths: [markWidth, nameWidth, markWidth],
      borders: NO_GRID,
    }),
    new Paragraph({
      children: [],
      border: { bottom: { style: BorderStyle.THICK_THIN_MEDIUM_GAP, size: 18, color: ACCENT, space: 1 } },
      spacing: { after: 240, line: 120, lineRule: LineRuleType.EXACT },
    }),
  ];
}

const gapLines = (lines: number) => new Paragraph({ children: [], spacing: { after: 0, line: LINE_TWIPS * lines, lineRule: LineRuleType.EXACT } });

const wraps = (text: string, perLine: number) => Math.max(0, Math.ceil([...text].length / perLine) - 1);

/** 총회 자료 표지 — 학생회 한컴 양식 그대로: 위쪽 두 줄 사이 '인 하 대 학 교 / 기구', 아래쪽 회의·문서 이름, 명의, 날짜 */
function cover(b: Extract<Block, { t: "cover" }>): Paragraph[] {
  const inset = { left: 740, right: 1020 }; // 선이 쪽 가운데 14.4cm (표본: 3.3~17.7cm)
  const rule = { style: BorderStyle.SINGLE, size: 8, color: INK, space: 10 };
  const center = (text: string, size: number, after = 0) => paragraphs(text, { bold: true, size, align: "center", after, line: Math.round(lineFor(size) * 1.05) });
  return [
    gapLines(1),
    new Paragraph({
      children: [run("인하대학교", { bold: true, size: 96, spacing: 160 })],
      alignment: AlignmentType.CENTER,
      indent: inset,
      border: { top: rule },
      spacing: { before: 0, after: 120, line: lineFor(96), lineRule: LineRuleType.EXACT },
    }),
    new Paragraph({
      children: [run(b.org, { bold: true, size: 70, spacing: 85 })],
      alignment: AlignmentType.CENTER,
      indent: inset,
      border: { bottom: rule },
      spacing: { after: 0, line: lineFor(70), lineRule: LineRuleType.EXACT },
    }),
    // 기구 35pt는 한 줄 10자, 회의·문서 줄 26pt는 19자쯤 — 넘쳐 줄이 늘면 그만큼 가운데 빈 줄을 줄인다(빈 줄 1 = 330)
    gapLines(Math.max(4, 17 - Math.ceil((wraps(b.org, 10) * 1050 + b.lines.reduce((n, l) => n + wraps(l, 19), 0) * 820) / 330))),
    ...b.lines.flatMap((l, i) => center(l, 52, i === b.lines.length - 1 ? 0 : 60)),
    gapLines(2),
    ...center(b.signer, 36, 200),
    ...center(b.date, 30),
  ];
}

/** - 목차 - : 선 없는 두 칸 표(제목 | 쪽) — 탭 위치를 무시하는 뷰어(한글 등)에서도 쪽 번호가 오른쪽 끝에 맞는다 */
function toc(items: TocItem[]): (Paragraph | Table)[] {
  const pageWidth = 900;
  const textWidth = CONTENT - 600 - pageWidth;
  const rows = items.map((i) => {
    const size = i.level === 1 ? 36 : 28;
    const para = (text: string, align: "left" | "right") =>
      new Paragraph({
        children: [run(text, { bold: i.level === 1, size })],
        alignment: ALIGN[align],
        indent: align === "left" ? { left: i.level === 1 ? 0 : 400 } : undefined,
        spacing: { before: i.level === 1 ? 220 : 40, after: 40, line: lineFor(size) + 60, lineRule: LineRuleType.EXACT },
      });
    return new TableRow({
      children: [
        new TableCell({ width: { size: textWidth, type: WidthType.DXA }, children: [para(i.text, "left")] }),
        new TableCell({ width: { size: pageWidth, type: WidthType.DXA }, children: [para(`${i.page}p`, "right")] }),
      ],
    });
  });
  return [
    gapLines(2),
    ...paragraphs("- 목차 -", { bold: true, size: 48, align: "center", after: 360 }),
    new Table({
      rows,
      width: { size: textWidth + pageWidth, type: WidthType.DXA },
      columnWidths: [textWidth, pageWidth],
      borders: NO_GRID,
      alignment: AlignmentType.CENTER,
    }),
  ];
}

/* ---------------------------------------------------------------- 사령(辭令) */
// 인하대학교 총학생회 인사명령(2025-9) 꼴: 쪽마다 겹줄 테두리, 위에 붓글씨 '辭 令', 사람마다 학과·학년·성명(굵게)·직책을
// 한 줄에 — 학과와 직책은 칸 너비에 글자를 고르게 벌리고, 任命·辭意受理 같은 한자 표시는 굵게. 아래에 날짜와 명의.
// 쪽 테두리(pgBorders)는 한글에서 빠질 수 있어 테두리는 쪽만 한 겹줄 표로 그린다.
const ORDER_MARGIN = { top: 1134, bottom: 1134, left: 1021, right: 1021, header: 567, footer: 567 };
const ORDER_WIDTH = PAGE.width - ORDER_MARGIN.left - ORDER_MARGIN.right;
/** 테두리 표 높이 — 쪽 본문보다 조금 낮게 둬 뒤따르는 쪽 나눔 문단이 같은 쪽에 남게 한다 */
const ORDER_HEIGHT = PAGE.height - ORDER_MARGIN.top - ORDER_MARGIN.bottom - 360;
const FRAME = { style: BorderStyle.DOUBLE, size: 6, color: INK };

function orderPage(title: string, people: OrderRow[], date: string, signer: string): Table {
  const inner = ORDER_WIDTH - 1400; // 테두리 안 좌우 여백 각 0.7cm + 사람 표 들여 둠
  // 학과 | 학년 | 성명 | 任命 | 직책 | 辭意受理
  const cols = twips([21, 10, 13, 9, 26, 21], inner);
  const serif = (text: string, o: ParaOpts = {}) => paragraphs(text, { font: SERIF, size: 22, line: 330, ...o });
  const cellOf = (children: Paragraph[], i: number) =>
    new TableCell({ children, width: { size: cols[i], type: WidthType.DXA }, verticalAlign: VerticalAlign.CENTER, margins: { left: 60, right: 60 } });
  // 사람 줄 높이: 넷이면 표본처럼 넉넉히(2.4cm), 많으면 좁힌다 — 한 쪽 최대 6명(forms.appointBlocks가 나눈다)
  const rowH = Math.max(1100, Math.min(1500, Math.floor(7600 / Math.max(people.length, 1))));
  const mark = (text: string) => serif(text, { bold: true, align: "distribute", line: 300 });
  const rows = people.map(
    (p) =>
      new TableRow({
        cantSplit: true,
        height: { value: rowH, rule: HeightRule.ATLEAST },
        children: [
          cellOf(serif(p.dept, { align: "distribute" }), 0),
          cellOf(serif(p.grade, { align: "center" }), 1),
          cellOf(serif(p.name, { align: "center", bold: true, size: 24 }), 2),
          cellOf(p.pre ? mark(p.pre) : [empty()], 3),
          cellOf(serif(p.role, { align: "distribute", line: 300 }), 4),
          cellOf(p.post ? mark(p.post) : [empty()], 5),
        ],
      }),
  );
  const list = new Table({ rows, width: { size: inner, type: WidthType.DXA }, columnWidths: cols, borders: NO_GRID, alignment: AlignmentType.CENTER });
  const used = rowH * people.length;
  const children: (Paragraph | Table)[] = [
    new Paragraph({ children: [], spacing: { after: 0, line: 900, lineRule: LineRuleType.EXACT } }),
    new Paragraph({
      children: [run(title, { font: BRUSH, size: 80, spacing: 0 })],
      alignment: AlignmentType.CENTER,
      spacing: { after: 0, line: 1200, lineRule: LineRuleType.EXACT },
    }),
    new Paragraph({ children: [], spacing: { after: 0, line: people.length > 4 ? 500 : 900, lineRule: LineRuleType.EXACT } }),
    list,
    // 사람 표 아래 남는 자리를 날짜 위에 두어 날짜·명의가 쪽 아래쪽 1/4에 오게 한다
    new Paragraph({ children: [], spacing: { after: 0, line: Math.max(600, ORDER_HEIGHT - 5900 - used - (people.length > 4 ? 0 : 400)), lineRule: LineRuleType.EXACT } }),
    ...serif(date, { size: 30, align: "center", line: 450, after: 500 }),
    ...paragraphs(signer, { font: SERIF, size: 36, bold: true, align: "center", line: 540, spacing: 10 }),
  ];
  return new Table({
    rows: [
      new TableRow({
        cantSplit: true,
        height: { value: ORDER_HEIGHT, rule: HeightRule.EXACT },
        children: [new TableCell({ children, width: { size: ORDER_WIDTH, type: WidthType.DXA }, margins: { left: 400, right: 400 } })],
      }),
    ],
    width: { size: ORDER_WIDTH, type: WidthType.DXA },
    columnWidths: [ORDER_WIDTH],
    borders: { top: FRAME, bottom: FRAME, left: FRAME, right: FRAME, insideHorizontal: NONE, insideVertical: NONE },
  });
}

function order(b: Extract<Block, { t: "order" }>): (Paragraph | Table)[] {
  return b.pages.flatMap((people, i) => [
    orderPage(b.title, people, b.date, b.signer),
    new Paragraph({
      children: i < b.pages.length - 1 ? [new PageBreak()] : [],
      spacing: { before: 0, after: 0, line: 20, lineRule: LineRuleType.EXACT },
    }),
  ]);
}

/* ---------------------------------------------------------------- 공문(기안문) */
// 행정업무규정 시행규칙 별지 제1호서식 + 인하대학교 총학생회 발신공문(한컴)에서 잰 꼴:
// 머리는 마크 + 자간을 벌린 기관명(명조 18pt 굵게), 수신자·(경유)·참조·제목은 '이름 : 내용'(이름 칸 고르게 벌림),
// 제목 아래 가는 줄, 본문 명조 12pt·줄 22pt(단계마다 한 자씩 들여 씀), 발신 명의 명조 20pt,
// 끝 칸은 회색 띠 아래 고딕 9pt — 직위는 작게·이름은 굵게, '/'가 두 줄에서 같은 자리에 오게 탭으로 맞춘다.

const BAR = "D9D9D9";
/** 끝 칸 탭 자리(왼쪽 여백에서 twip) — 이름 다음 값 / 접수 / '/ 홈페이지·전자우편' */
const FOOT_TAB = { value: 760, receipt: 5600, slash: 6200 } as const;

const serif = (text: string, o: RunOpts = {}) => run(text, { font: SERIF, size: LETTER.body, ...o });
const footRun = (text: string, o: RunOpts = {}) => run(text, { size: LETTER.foot, ...o });

/** 기관명을 한 줄에 맞게 자간을 벌린다(너무 길면 글자를 줄인다) — 총학생회 머리 '인 하 대 학 교  총 학 생 회' */
function spacedName(org: string, width: number): { size: number; spacing: number } {
  const chars = [...org.replace(/\s+/g, "")].length || 1;
  const spaces = (org.trim().match(/\s+/g) ?? []).length;
  for (let size = 36; size >= 24; size -= 2) {
    const em = size * 10;
    const room = width - chars * em - spaces * em * 0.5 - 200;
    if (room >= 0) return { size, spacing: Math.max(0, Math.min(Math.round(em * 0.5), Math.floor(room / (chars + spaces)))) };
  }
  return { size: 24, spacing: 0 };
}

function letterHead(org: string, emblem?: Uint8Array): Table {
  const markWidth = 1250;
  const nameWidth = CONTENT - markWidth * 2;
  const { size, spacing } = spacedName(org, nameWidth);
  return new Table({
    width: { size: CONTENT, type: WidthType.DXA },
    columnWidths: [markWidth, nameWidth, markWidth],
    borders: NO_GRID,
    rows: [
      new TableRow({
        height: { value: LETTER.mast, rule: HeightRule.ATLEAST },
        children: [
          new TableCell({
            width: { size: markWidth, type: WidthType.DXA },
            verticalAlign: VerticalAlign.CENTER,
            children: [new Paragraph({ children: emblem ? [emblemRun(emblem, 66)] : [], spacing: { line: 240, lineRule: LineRuleType.AUTO } })],
          }),
          new TableCell({
            width: { size: nameWidth, type: WidthType.DXA },
            verticalAlign: VerticalAlign.CENTER,
            children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [serif(org, { size, bold: true, spacing })] })],
          }),
          new TableCell({ width: { size: markWidth, type: WidthType.DXA }, children: [empty()] }),
        ],
      }),
    ],
  });
}

/** 수신자·(경유)·참조·제목 — 이름 칸(고르게 벌림) | ' : ' | 내용 */
function letterFields(rows: [string, string][]): Table {
  const valueWidth = CONTENT - LETTER.label - LETTER.colon;
  const cellP = (text: string, align: AlignAll) =>
    new Paragraph({
      alignment: ALIGN[align],
      children: text ? [serif(text)] : [],
      spacing: { before: 0, after: 0, line: LETTER.headLine, lineRule: LineRuleType.EXACT },
    });
  const td = (width: number, p: Paragraph) =>
    new TableCell({ width: { size: width, type: WidthType.DXA }, margins: { top: 0, bottom: 0, left: 0, right: 0 }, children: [p] });
  return new Table({
    width: { size: CONTENT, type: WidthType.DXA },
    columnWidths: [LETTER.label, LETTER.colon, valueWidth],
    borders: NO_GRID,
    rows: rows.map(
      ([label, value]) =>
        new TableRow({
          cantSplit: true,
          children: [
            // '(경유)'는 괄호째 왼쪽에, 두 글자 이름(참조·제목)은 세 글자 칸에 고르게
            td(LETTER.label, cellP(label, label.startsWith("(") ? "left" : "distribute")),
            td(LETTER.colon, cellP(label.startsWith("(") ? "" : ":", "center")),
            td(valueWidth, cellP(value, "left")),
          ],
        }),
    ),
  });
}

/** 본문 한 문단(여러 줄) — 1. → 가. → 1) → 가) 단계마다 한 자씩 들여 쓰고, 둘째 줄은 글머리 뒤에 맞춘다. 글머리 없는 줄은 바로 위 항목의 글 시작에 */
function outlineParas(text: string): Paragraph[] {
  const em = LETTER.body * 10;
  let left = 0;
  return text.split("\n").map((raw) => {
    const line = raw.trim();
    const spacing = { before: 0, after: 0, line: line ? LETTER.line : Math.round(LETTER.line / 2), lineRule: LineRuleType.EXACT };
    if (!line) return new Paragraph({ children: [], spacing });
    if (isNoticeLine(line)) return new Paragraph({ alignment: AlignmentType.CENTER, children: [serif(line.replace(/\s+/g, " "))], spacing });
    const level = outlineLevel(line);
    if (level >= 0) {
      const marker = /^\S+/.exec(line)![0];
      const hanging = Math.round([...marker].reduce((w, ch) => w + (/[가-힣]/.test(ch) ? em : em * 0.55), 0) + em * 0.45);
      left = level * LETTER.step + hanging;
      return new Paragraph({ alignment: AlignmentType.BOTH, indent: { left, hanging }, children: [serif(line)], spacing });
    }
    return new Paragraph({ alignment: AlignmentType.BOTH, indent: { left }, children: [serif(line)], spacing });
  });
}

/** 끝 칸 한 줄 — 탭으로 칸을 맞춘다 */
const footLine = (children: TextRun[], stops: number[], after = 0, keepNext = true) =>
  new Paragraph({
    children,
    keepNext, // 끝 칸 다섯 줄은 한 쪽에 같이
    keepLines: true,
    tabStops: stops.map((position) => ({ type: TabStopType.LEFT, position })),
    spacing: { before: 0, after, line: LETTER.footLine, lineRule: LineRuleType.EXACT },
  });

function letter(b: LetterBlock, emblem?: Uint8Array): (Paragraph | Table)[] {
  const out: (Paragraph | Table)[] = [
    letterHead(b.org, emblem),
    new Paragraph({ children: [], spacing: { after: 0, line: 160, lineRule: LineRuleType.EXACT } }),
    letterFields([
      ["수신자", b.to],
      ["(경유)", b.via],
      ["참조", b.cc],
      ["제목", b.title],
    ]),
    // 제목 바로 아래 가는 줄 (총학생회 공문·기안문 공통)
    new Paragraph({
      children: [],
      border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: INK, space: 1 } },
      spacing: { before: 0, after: 120, line: 80, lineRule: LineRuleType.EXACT },
    }),
  ];
  for (const p of b.paragraphs) out.push(...outlineParas(p));
  if (b.attachments.length) {
    // 붙임  1. ○○ 1부.\n      2. ○○ 1부.  끝. — 둘째 줄부터 '붙임' 뒤에 맞춘다
    const em = LETTER.body * 10;
    const indent = em * 3;
    out.push(new Paragraph({ children: [], spacing: { line: LETTER.line, lineRule: LineRuleType.EXACT } }));
    b.attachments.forEach((a, i) =>
      out.push(
        new Paragraph({
          indent: { left: indent, hanging: i === 0 ? indent : 0 },
          tabStops: [{ type: TabStopType.LEFT, position: indent }],
          children: i === 0 ? [serif("붙임"), serif(`\t${a}`)] : [serif(a)],
          spacing: { before: 0, after: 0, line: LETTER.line, lineRule: LineRuleType.EXACT },
        }),
      ),
    );
  }
  // 발신 명의 — 쪽 아래 회색 띠 바로 위, 가운데. 쪽 아래로 내리는 빈 높이는 앞 여백으로 준다
  // (고정 줄 높이가 아주 큰 빈 문단은 한글이 다르게 그릴 수 있다)
  out.push(
    new Paragraph({
      alignment: AlignmentType.CENTER,
      keepNext: true,
      children: [serif(b.sender, { size: LETTER.sender, spacing: 30 })],
      spacing: { before: 600 + b.fill, after: 300, line: LETTER.sender * 14, lineRule: LineRuleType.EXACT },
    }),
  );
  if (b.recipients.length)
    out.push(
      new Paragraph({
        keepNext: true,
        indent: { left: 1000, hanging: 1000 },
        tabStops: [{ type: TabStopType.LEFT, position: 1000 }],
        children: [serif("수신자"), serif(`\t${b.recipients.join(", ")}`)],
        spacing: { before: 0, after: 0, line: LETTER.line, lineRule: LineRuleType.EXACT },
      }),
    );
  // 회색 띠
  out.push(
    new Paragraph({
      keepNext: true,
      children: [],
      border: { bottom: { style: BorderStyle.SINGLE, size: 48, color: BAR, space: 0 } },
      spacing: { before: 80, after: 220, line: 40, lineRule: LineRuleType.EXACT },
    }),
  );
  // 기안자·검토자·결재권자 — 직위는 작게, 이름은 굵게 벌려서. 셋까지 같은 간격으로
  const step = Math.floor(CONTENT / Math.max(2, b.signers.length));
  const signRuns = b.signers.flatMap((s, i) => [
    ...(i ? [footRun("\t")] : []),
    footRun(s.title, { size: 15 }),
    ...(s.name ? [footRun("  "), footRun(s.name, { size: 20, bold: true, spacing: 60 })] : []),
  ]);
  const value = (text: string) => footRun(text ? `\t${text}` : "\t");
  out.push(
    footLine(signRuns, b.signers.slice(1).map((_, i) => step * (i + 1)), 80),
    footLine([footRun("협조자"), value(b.coop)], [FOOT_TAB.value], 40),
    footLine([footRun("시행"), value(b.issue), footRun("\t접수"), footRun(b.receipt ? `  ${b.receipt}` : "")], [FOOT_TAB.value, FOOT_TAB.receipt]),
    footLine([footRun("우"), value([b.post, b.address].filter(Boolean).join("  ")), footRun(`\t/  ${b.web}`)], [FOOT_TAB.value, FOOT_TAB.slash]),
    footLine(
      [footRun("전화"), value(b.tel ? b.tel : ""), footRun(`   전송  ${b.fax}`), footRun(`\t/  ${b.email}`), footRun(`   /  ${b.open}`)],
      [FOOT_TAB.value, FOOT_TAB.slash],
      0,
      false,
    ),
  );
  return out;
}

function body(blocks: Block[], emblem?: Uint8Array): (Paragraph | Table)[] {
  const out: (Paragraph | Table)[] = [];
  for (const b of blocks) {
    if (b.t === "masthead") out.push(...masthead(b.org, emblem));
    else if (b.t === "cover") out.push(...cover(b));
    else if (b.t === "toc") out.push(...toc(b.items));
    else if (b.t === "order") out.push(...order(b));
    else if (b.t === "letter") out.push(...letter(b, emblem));
    else if (b.t === "pagebreak") out.push(new Paragraph({ children: [new PageBreak()], spacing: { after: 0, line: 240, lineRule: LineRuleType.EXACT } }));
    else if (b.t === "section") continue;
    else if (b.t === "table") out.push(tableOf(b, CONTENT), empty(b.plain ? 60 : 160));
    else if (b.t === "title") out.push(...paragraphs(b.text, { bold: true, align: "center", size: 40, before: 120, after: 360, spacing: 40 }));
    else if (b.t === "heading") {
      out.push(
        new Paragraph({
          children: [run(b.text, { bold: true, size: style.heading })],
          spacing: { before: 280, after: 140, line: lineFor(style.heading), lineRule: LineRuleType.EXACT },
          border: style.headingRule ? { bottom: { style: BorderStyle.SINGLE, size: 6, color: ACCENT, space: 2 } } : undefined,
          keepNext: true,
        }),
      );
    } else if (b.t === "subheading") {
      // 총회 자료 꼴: '1. 전체 사업 계획서'는 보통 굵기로 들여 쓰고, '1) 수입'은 굵게 왼쪽 끝에서
      const numbered = style.subNumbered && /^\d+\.\s/.test(b.text);
      out.push(
        new Paragraph({
          children: [run(b.text, { bold: !numbered, size: style.sub })],
          indent: numbered ? { left: 500 } : undefined,
          spacing: { before: numbered ? 0 : 160, after: numbered ? 200 : 100, line: lineFor(style.sub), lineRule: LineRuleType.EXACT },
          keepNext: true,
        }),
      );
    } else if (b.t === "rule") {
      // 기안문의 머리·끝 가로줄 — 1.5pt로 또렷하게
      out.push(
        new Paragraph({
          children: [],
          border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: INK, space: 1 } },
          spacing: { after: 200, line: 120, lineRule: LineRuleType.EXACT },
        }),
      );
    } else if (b.t === "gap") {
      if (b.lines === 0) continue;
      out.push(new Paragraph({ children: [], spacing: { after: 0, line: LINE_TWIPS * (b.lines ?? 1), lineRule: LineRuleType.EXACT } }));
    } else if (b.t === "para" && b.big) {
      out.push(...paragraphs(b.text, { bold: true, align: "center", size: 32, before: 240, after: 160, spacing: 20 }));
    } else if (b.t === "para") {
      const long = !b.align && [...b.text].length > 45;
      out.push(
        ...paragraphs(b.text, {
          bold: b.bold,
          align: b.align ?? (long ? "justify" : "left"),
          size: b.small ? 18 : SIZE,
          color: b.small ? MUTED : undefined,
          hang: b.hang,
          lists: !b.hang && !b.small,
          after: 100,
        }),
      );
    }
  }
  return out;
}

const pageFooter = () =>
  new Footer({
    children: [
      new Paragraph({
        alignment: AlignmentType.CENTER,
        children: [new TextRun({ children: ["- ", PageNumber.CURRENT, " -"], size: 18, color: MUTED, font: FONT })],
      }),
    ],
  });

export function blocksToDocument(blocks: Block[], o: DocOptions = {}): Document {
  style = o.preset === "assembly" || blocks.some((b) => b.t === "cover") ? ASSEMBLY : BASE; // 표지가 있으면 총회 자료다
  try {
    return build(blocks, o);
  } finally {
    style = BASE;
  }
}

function build(blocks: Block[], o: DocOptions): Document {
  const cov = blocks.find((b) => b.t === "cover");
  const ord = blocks.find((b) => b.t === "order");
  const let_ = blocks.find((b) => b.t === "letter");
  const title = (
    blocks.find((b) => b.t === "title")?.text ??
    (cov?.t === "cover" ? cov.lines.at(-1) : ord?.t === "order" ? "사령" : let_?.t === "letter" ? let_.title : "") ??
    ""
  ).replace(/\s+/g, "");
  // 공문은 기안문처럼 명조 본문, 쪽 번호 없음 (총학생회 발신공문 그대로) — 끝 칸만 고딕
  if (let_)
    return new Document({
      creator: "학생회 업무 AI",
      title,
      styles: { default: { document: { run: { font: SERIF, size: LETTER.body } } } },
      sections: [{ properties: { page: { size: PAGE, margin: MARGIN } }, children: body(blocks, o.emblem) }],
    });
  // 사령은 쪽마다 테두리·명의가 있는 한 장짜리 꼴 — 쪽 번호 없이 좁은 여백으로
  if (ord)
    return new Document({
      creator: "학생회 업무 AI",
      title,
      styles: { default: { document: { run: { font: SERIF, size: SIZE } } } },
      sections: [{ properties: { page: { size: PAGE, margin: ORDER_MARGIN } }, children: body(blocks, o.emblem) }],
    });
  // 'section' 앞(표지·목차)은 쪽 번호 없이, 뒤는 1쪽부터 센다. 없으면 한 구역에 번호를 단다
  const cut = blocks.findIndex((b) => b.t === "section");
  const parts =
    cut < 0
      ? [{ blocks, numbered: true }]
      : [
          { blocks: blocks.slice(0, cut), numbered: false },
          { blocks: blocks.slice(cut + 1), numbered: true },
        ];
  return new Document({
    creator: "학생회 업무 AI",
    title,
    styles: { default: { document: { run: { font: FONT, size: SIZE }, paragraph: { spacing: { line: LINE_TWIPS, lineRule: LineRuleType.EXACT } } } } },
    // 머리글은 두지 않는다 (2026-11-28 사용자 결정) — 첫 쪽 본문의 마크·기관명(또는 표지)이 머리 역할, 쪽 번호만 바닥글에
    sections: parts.map((p) => ({
      properties: { type: SectionType.NEXT_PAGE, page: { size: PAGE, margin: MARGIN, ...(p.numbered && cut >= 0 ? { pageNumbers: { start: 1 } } : {}) } },
      ...(p.numbered ? { footers: { default: pageFooter() } } : {}),
      children: body(p.blocks, o.emblem),
    })),
  });
}

export const docxBlob = (blocks: Block[], o: DocOptions = {}): Promise<Blob> => Packer.toBlob(blocksToDocument(blocks, o));
