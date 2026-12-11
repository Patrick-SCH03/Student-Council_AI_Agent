// 감사 자료 양식 고쳐 받기 — 서버가 읽은 표(칸 배치 그대로)에 고른 고치기와 채운 칸을 넣어 새 Word(.docx)를 만든다.
// 한글(.hwp) 원본은 고쳐 쓸 수 없어 표만 옮긴다 — 표지·목차·표 밖 글은 빠진다(화면이 알린다).
// 네트워크·DOM 없음 — 단위 테스트가 바로 불러 쓴다.

import type { Block, Cell, TableBlock } from "./office/blocks.ts";

export type DCell = { col: number; span: number; rows: number; text: string };
export type DTable = {
  kind: "overview" | "detail" | "receipt" | "pledge";
  cols: number;
  rows: DCell[][];
  title: string;
  title_no: string;
  title_name: string;
  name: string;
  optional: string;
  section: string;
  slots: Record<string, [number, number]>;
  needs: string[];
  rank: number | null;
};
export type Change = { table: number; row: number; col: number; before: string; after: string };
export type FormEdit = { id: string; code: string; title: string; detail: string; on: boolean; changes: Change[]; order: number[]; rank: number | null };
export type FormDraft = { tables: DTable[]; edits: FormEdit[]; skipped?: number; truncated?: boolean };

/** 칸에 넣을 글: 표 번호 → 칸 이름(기획의도…) → 글 */
export type Fills = Record<number, Record<string, string>>;

export const DETAIL_FIELDS = ["기획의도", "사업내용", "사업평가", "개선방향"] as const;
const DEFAULT_SECTION: Record<DTable["kind"], string> = {
  overview: "사업계획서 및 평가서",
  detail: "사업계획서 및 평가서",
  receipt: "영수증철",
  pledge: "공약평가서",
};

const at = (t: DTable, row: number, col: number) => t.rows[row]?.find((c) => c.col === col);

/** 고른 고치기를 표 사본에 넣는다 — 칸 글이 읽었을 때(before)와 다르면 그 고치기는 건너뛴다.
 * 영수증철 제목은 사업번호(col 0)와 사업명(col 1)을 따로 고치고, 하나라도 바뀌면 '번호. 이름'으로 다시 쓴다.
 * 채운 칸은 비워도 그대로 비운다(사용자가 지운 것) */
export function applyEdits(draft: FormDraft, chosen: Set<string>, fills: Fills = {}): DTable[] {
  const tables: DTable[] = draft.tables.map((t) => ({ ...t, rows: t.rows.map((r) => r.map((c) => ({ ...c }))) }));
  for (const e of draft.edits) {
    if (!chosen.has(e.id)) continue;
    for (const ch of e.changes) {
      const t = tables[ch.table];
      if (!t) continue;
      if (ch.row < 0) {
        const key = ch.col === 0 ? "title_no" : "title_name";
        if (t[key] === ch.before) t[key] = ch.after;
        continue;
      }
      const c = at(t, ch.row, ch.col);
      if (c && c.text === ch.before) c.text = ch.after;
    }
  }
  for (const [ti, byField] of Object.entries(fills)) {
    const t = tables[Number(ti)];
    if (!t) continue;
    for (const [field, text] of Object.entries(byField)) {
      const slot = t.slots[field];
      const c = slot && at(t, slot[0], slot[1]);
      if (c) c.text = text.trim();
    }
  }
  tables.forEach((t, i) => {
    const o = draft.tables[i];
    if (t.kind === "receipt" && (t.title_no !== o.title_no || t.title_name !== o.title_name))
      t.title = t.title_no ? `${t.title_no}. ${t.title_name}` : t.title_name;
  });
  return tables;
}

/** 칸 글 (고친 뒤) — 초안 요청에 함께 보낸다 */
export function slotText(t: DTable, field: string): string {
  const slot = t.slots[field];
  return (slot && at(t, slot[0], slot[1])?.text) || "";
}

/** 문서에 넣을 표 순서: 원래 순서에서 고른 빈 세부 표를 세부 표 끝에 더하고, 순서 고치기를 골랐으면 세부 표를 전체 표 차례로 */
export function tableOrder(draft: FormDraft, chosen: Set<string>): number[] {
  const ts = draft.tables;
  const base = ts.map((_, i) => i).filter((i) => !ts[i].optional);
  const extra = ts.map((_, i) => i).filter((i) => ts[i].optional && chosen.has(ts[i].optional));
  let details = [...base.filter((i) => ts[i].kind === "detail"), ...extra];
  const orderEdit = draft.edits.find((e) => e.code === "form-detail-order");
  if (orderEdit && chosen.has(orderEdit.id)) {
    const renamed = new Map(draft.edits.filter((e) => e.code === "form-detail-unknown" && chosen.has(e.id)).map((e) => [e.changes[0]?.table, e.rank]));
    const place = (i: number) => (renamed.has(i) ? renamed.get(i) : ts[i].rank) ?? Number.MAX_SAFE_INTEGER;
    details = details.map((i, k) => [i, k] as const).sort((a, b) => place(a[0]) - place(b[0]) || a[1] - b[1]).map(([i]) => i);
  }
  const out: number[] = [];
  const lastDetail = base.reduce((last, i, k) => (ts[i].kind === "detail" ? k : last), -1);
  let d = 0;
  base.forEach((i, k) => {
    if (ts[i].kind === "detail") out.push(details[d++]);
    else out.push(i);
    if (k === lastDetail) out.push(...details.slice(d)); // 원래 세부 표 뒤에 더한 빈 표
  });
  if (lastDetail < 0) {
    // 세부 표가 하나도 없던 문서 — 전체 표 바로 뒤에
    const ov = out.findIndex((i) => ts[i].kind === "overview");
    out.splice(ov + 1, 0, ...details);
  }
  return out;
}

/** 열 너비 비율 — 한 칸짜리 칸의 가장 긴 줄로 어림 (세부 표는 이름 칸 18%) */
function widths(t: DTable): number[] {
  if (t.kind === "detail" && t.cols === 2) return [18, 82];
  const w = Array.from({ length: t.cols }, () => 4);
  for (const row of t.rows)
    for (const c of row)
      if (c.span === 1) w[c.col] = Math.max(w[c.col], Math.min(30, Math.max(...c.text.split("\n").map((l) => [...l].length))) + 2);
  return w;
}

function tableBlock(t: DTable): TableBlock {
  const headRow = t.kind === "detail" ? -1 : 0; // 전체 표·영수증철·공약 표는 첫 줄이 머리
  const rows = t.rows.map((row, r) =>
    row.map((c): Cell => {
      const label = r === headRow || (t.kind === "detail" && (c.col === 0 || (r === 0 && c.span === t.cols)));
      return {
        text: c.text,
        col: c.col,
        ...(c.span > 1 ? { span: c.span } : {}),
        ...(c.rows > 1 ? { rowSpan: c.rows } : {}),
        ...(label ? { bold: true, align: "center" as const, shade: true } : {}),
      };
    }),
  );
  return { t: "table", widths: widths(t), header: [], rows };
}

/** 고친 표 → Word 블록. 장 제목은 원래 문서의 것(없으면 기본 이름), 영수증철은 표 위에 '1. 사업명' */
export function formBlocks(draft: FormDraft, chosen: Set<string>, fills: Fills = {}): Block[] {
  const tables = applyEdits(draft, chosen, fills);
  const out: Block[] = [];
  let section: string | null = null;
  let sub = "";
  for (const i of tableOrder(draft, chosen)) {
    const t = tables[i];
    const head = t.section || DEFAULT_SECTION[t.kind];
    if (head !== section) {
      out.push({ t: "heading", text: head });
      section = head;
      sub = "";
    }
    // 사업계획서 장 안의 두 갈래 — 점검은 이 줄을 제목으로만 본다
    const want = t.kind === "overview" ? "1. 전체 사업계획서 및 평가서" : t.kind === "detail" ? "2. 세부 사업계획서 및 평가서" : "";
    if (want && want !== sub) {
      out.push({ t: "subheading", text: want });
      sub = want;
    }
    if (t.kind === "receipt" && t.title) out.push({ t: "para", text: t.title, bold: true });
    out.push(tableBlock(t));
    out.push({ t: "gap" });
  }
  return out;
}

/** '양식.hwp' → '양식 (고침).docx' */
export const fixedFormName = (rel: string) => `${(rel.split("/").pop() ?? rel).replace(/\.(hwpx?|docx)$/i, "")} (고침).docx`;
