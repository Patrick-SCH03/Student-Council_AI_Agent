// 정산서 엑셀 고쳐 받기 — 서버가 알려 준 '어느 칸을 무엇으로'(api/app/auditkit/settle_fix.py)를 원본 사본에 적용한다.
// 정산서는 서버로 다시 보내지 않는다. 칸의 지금 값이 서버가 읽은 값(old)과 다르면 고치지 않는다(다른 파일·이미 고친 파일).
// 무거운 라이브러리라 화면은 버튼을 누를 때 이 파일을 불러온다.

import ExcelJS from "exceljs";
import { unzipSync, zipSync } from "fflate";

export type CellFix = {
  code: string;
  sheet: string;
  row: number;
  col: number;
  cell: string;
  old: number | string | null;
  value: number | string;
  formula: string;
  text: boolean;
  title: string;
  detail: string;
  on: boolean;
};

export type FixResult = { done: CellFix[]; skipped: { fix: CellFix; reason: string }[] };

type Cell = ExcelJS.Cell;

/** 칸에 보이는 값 — 함수면 저장된 계산 결과, 날짜는 'YYYY-MM-DD' */
export function shown(cell: Cell): number | string | null {
  let v: unknown = cell.value;
  if (v && typeof v === "object" && !(v instanceof Date)) {
    const o = v as { result?: unknown; richText?: { text: string }[]; text?: string };
    if ("result" in o) v = o.result;
    else if (o.richText) v = o.richText.map((r) => r.text).join("");
    else if (typeof o.text === "string") v = o.text;
    else return null;
  }
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10);
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") return v;
  if (v === null || v === undefined) return null;
  return String(v);
}

/** 서버가 읽은 값과 같은가 — 숫자는 반올림·쉼표 차이를 넘긴다 (서버도 정수로 읽음) */
export function same(cell: Cell, old: CellFix["old"]): boolean {
  const now = shown(cell);
  if (old === null) return now === null || now === "";
  if (typeof old === "number") {
    const digits = typeof now === "string" ? now.replace(/[,\s원]/g, "") : "";
    const n = typeof now === "number" ? now : digits ? Number(digits) : NaN; // 빈 칸·공백은 0이 아니다
    return Number.isFinite(n) && Math.round(n) === old;
  }
  return now !== null && String(now).trim().startsWith(old.trim());
}

const hasFormula = (cell: Cell) => {
  const v = cell.value as { formula?: string; sharedFormula?: string } | null;
  return !!v && typeof v === "object" && ("formula" in v || "sharedFormula" in v);
};

/** 공유 함수의 기준 칸을 바꾸기 전에, 그 함수를 따라 쓰던 칸들을 각자의 함수로 풀어 둔다 (기준 칸이 바뀌어도 그대로 남게) */
function detachShared(ws: ExcelJS.Worksheet, address: string): void {
  ws.eachRow({ includeEmpty: false }, (row) => {
    row.eachCell({ includeEmpty: false }, (c) => {
      const v = c.value as { sharedFormula?: string; result?: unknown } | null;
      if (v && typeof v === "object" && v.sharedFormula === address) {
        c.value = { formula: c.formula, result: v.result } as ExcelJS.CellFormulaValue;
      }
    });
  });
}

const MAX_RANGE = 20_000;
const colNo = (letters: string) => [...letters.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
const colName = (n: number) => {
  let s = "";
  for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

/** 'D5' · 'D5:F7' → 칸 주소들 (너무 큰 범위는 null) */
function expand(a: string, b?: string): string[] | null {
  const p = /^\$?([A-Z]{1,3})\$?(\d+)$/i;
  const [m1, m2] = [p.exec(a), p.exec(b ?? a)];
  if (!m1 || !m2) return null;
  const [c1, c2] = [colNo(m1[1]), colNo(m2[1])].sort((x, y) => x - y);
  const [r1, r2] = [Number(m1[2]), Number(m2[2])].sort((x, y) => x - y);
  if ((c2 - c1 + 1) * (r2 - r1 + 1) > MAX_RANGE) return null;
  const out: string[] = [];
  for (let c = c1; c <= c2; c++) for (let r = r1; r <= r2; r++) out.push(`${colName(c)}${r}`);
  return out;
}

const REF = /\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?/gi;

/** 같은 시트 칸 참조. 어디를 가리키는지 다 모르면 null — 다른 시트('시트'!A1), 열·행 통째('F:F'), 아주 큰 범위 */
function refsOf(formula: string): string[] | null {
  if (formula.includes("!") || /(^|[^A-Z$])\$?[A-Z]{1,3}:\$?[A-Z]{1,3}($|[^A-Z0-9])|(^|[^A-Z0-9$])\$?\d+:\$?\d+/i.test(formula)) return null;
  const out: string[] = [];
  for (const m of formula.match(REF) ?? []) {
    const [a, b] = m.split(":");
    const cells = expand(a, b);
    if (!cells) return null;
    out.push(...cells);
  }
  return out;
}

/** 칸 값: 숫자, 글자("text" — SUM은 건너뛰고 +·−는 #VALUE!), 모름(null — 날짜·결과를 비운 함수) */
export type CellNum = number | "text" | null;

/** 더하기·빼기·곱하기·나누기·괄호·SUM만 계산한다. 그 밖의 함수는 null (엑셀이 열 때 다시 계산).
 *  모르는 칸을 쓰거나 글자 칸을 +·−에 쓰면 null — 엑셀과 다른 값을 적지 않게. SUM 안의 글자는 엑셀처럼 건너뛴다 */
export function evaluate(formula: string, num: (address: string) => CellNum): number | null {
  if (!/^[A-Z0-9$:+\-*/().,\s]+$/i.test(formula)) return null;
  let bad = false;
  const at = (address: string, inSum = false) => {
    const v = num(address);
    if (v === null || (v === "text" && !inSum)) bad = true;
    return typeof v === "number" ? v : 0;
  };
  let body = formula.replace(/SUM\(([^()]*)\)/gi, (_, args: string) => {
    let sum = 0;
    for (const arg of args.split(",").map((s) => s.trim()).filter(Boolean)) {
      if (/^-?\d+(\.\d+)?$/.test(arg)) sum += Number(arg);
      else {
        const [a, b] = arg.split(":");
        const cells = expand(a, b);
        if (!cells) return "NaN";
        for (const c of cells) sum += at(c, true);
      }
    }
    return `(${sum})`;
  });
  body = body.replace(REF, (ref) => (ref.includes(":") ? "NaN" : `(${at(ref.replace(/\$/g, "").toUpperCase())})`));
  if (bad || !/^[\d.+\-*/()\s]+$/.test(body)) return null;
  // 작은 재귀 하강 계산기 (eval 없이)
  let i = 0;
  const s = body.replace(/\s+/g, "");
  const peek = () => s[i];
  const num1 = (): number => {
    if (peek() === "-") return i++, -num1();
    if (peek() === "+") return i++, num1();
    if (peek() === "(") {
      i++;
      const v = expr();
      if (s[i++] !== ")") throw new Error("괄호");
      return v;
    }
    const m = /^\d+(\.\d+)?/.exec(s.slice(i));
    if (!m) throw new Error("숫자");
    i += m[0].length;
    return Number(m[0]);
  };
  const term = (): number => {
    let v = num1();
    while (peek() === "*" || peek() === "/") v = s[i++] === "*" ? v * num1() : v / num1();
    return v;
  };
  const expr = (): number => {
    let v = term();
    while (peek() === "+" || peek() === "-") v = s[i++] === "+" ? v + term() : v - term();
    return v;
  };
  try {
    const v = expr();
    return i === s.length && Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

/** 고친 칸을 따라 계산되는 함수의 저장된 결과를 새로 맞춘다 — 엑셀을 거치지 않고 다시 올려도 옛 결과로 지적하지 않게.
 *  계산할 수 없는 함수(다른 시트·IF 등)는 결과를 비워 둔다 (엑셀이 열 때 다시 계산) */
function refresh(wb: ExcelJS.Workbook, touched: Map<string, Set<string>>): void {
  for (const ws of wb.worksheets) {
    const formulas: { cell: Cell; refs: string[] | null; text: string }[] = [];
    ws.eachRow({ includeEmpty: false }, (row) =>
      row.eachCell({ includeEmpty: false }, (c) => {
        if (hasFormula(c) && c.formula) formulas.push({ cell: c, refs: refsOf(c.formula), text: c.formula });
      }),
    );
    if (!formulas.length) continue;
    const changed = new Set(touched.get(ws.name) ?? []);
    /** 빈 칸은 0, 숫자는 그대로, 글자는 "text", 날짜·결과를 비운 함수는 null (계산하지 않는다) */
    const num = (a: string): CellNum => {
      const c = ws.getCell(a);
      const v = shown(c);
      if (c.value instanceof Date) return null;
      if (typeof v === "number") return v;
      if (v === null) return hasFormula(c) ? null : 0;
      return typeof v === "string" && !hasFormula(c) ? "text" : null;
    };
    /** 결과만 바꾼다 — 배열 함수(shareType·ref)·공유 함수 표시는 그대로 둔다 */
    const setResult = (c: Cell, result: number | undefined) => {
      c.value = { ...(c.value as object), result } as ExcelJS.CellFormulaValue;
    };
    const names = [...touched.keys()];
    const mentions = (text: string) => names.some((n) => text.includes(`${n}!`) || text.includes(`'${n}'!`));
    /** 고친 칸에 기대는가 — 참조를 다 모르는 함수는 고친 시트를 가리킬 수 있으면 기댄다고 본다 */
    const depends = (f: (typeof formulas)[number]) =>
      changed.has(f.cell.address) ||
      (f.refs === null ? (f.text.includes("!") ? mentions(f.text) : changed.size > 0) : f.refs.some((r) => changed.has(r)));
    let moved = true;
    for (let pass = 0; pass < 20 && moved; pass++) {
      moved = false;
      for (const f of formulas) {
        if (!depends(f)) continue;
        // 계산할 수 없는 함수는 옛 결과를 비운다 (엑셀이 열 때 다시 계산)
        const v = f.refs === null ? null : evaluate(f.text, num);
        const next = v === null ? undefined : v;
        if (shown(f.cell) !== (next ?? null)) {
          setResult(f.cell, next);
          moved = true;
        }
        if (!changed.has(f.cell.address)) {
          changed.add(f.cell.address);
          moved = true;
        }
      }
    }
    // 사슬이 너무 길어 다 못 맞췄으면, 계산 없이 기대는 함수를 끝까지 따라가 결과를 모두 비운다 (옛 결과를 남기지 않게)
    if (moved) {
      for (let grew = true; grew; ) {
        grew = false;
        for (const f of formulas)
          if (!changed.has(f.cell.address) && depends(f)) {
            changed.add(f.cell.address);
            grew = true;
          }
      }
      for (const f of formulas) if (changed.has(f.cell.address)) setResult(f.cell, undefined);
    }
  }
}

/** 고른 것만 적용한다. 칸 값이 다르거나(다른 파일) 값 고치기 칸에 함수가 있으면 건너뛴다 */
export function applyFixes(wb: ExcelJS.Workbook, fixes: CellFix[]): FixResult {
  const out: FixResult = { done: [], skipped: [] };
  const seen = new Set<string>();
  const touched = new Map<string, Set<string>>(); // 시트 → 고친 칸 주소
  for (const fix of fixes) {
    const key = `${fix.sheet}!${fix.cell}`;
    if (seen.has(key)) {
      out.skipped.push({ fix, reason: "같은 칸을 이미 고쳤어요" });
      continue;
    }
    const ws = wb.getWorksheet(fix.sheet);
    if (!ws) {
      out.skipped.push({ fix, reason: `‘${fix.sheet}’ 시트를 찾지 못했어요` });
      continue;
    }
    const cell = ws.getCell(fix.row, fix.col);
    if (!same(cell, fix.old)) {
      out.skipped.push({ fix, reason: "칸 값이 점검할 때와 달라요 (다른 파일이거나 이미 고쳤어요)" });
      continue;
    }
    if (!fix.formula && hasFormula(cell)) {
      out.skipped.push({ fix, reason: "함수가 든 칸이라 그대로 뒀어요" });
      continue;
    }
    detachShared(ws, cell.address);
    if (fix.formula) cell.value = { formula: fix.formula, result: fix.value } as ExcelJS.CellFormulaValue;
    else if (fix.text) {
      // 글자 칸 — 다시 날짜로 바뀌지 않게. 읽어 온 칸들은 서식 객체를 함께 써서, 복사해 바꿔야 다른 칸이 따라 바뀌지 않는다
      cell.style = { ...cell.style, numFmt: "@" };
      cell.value = String(fix.value);
    } else cell.value = fix.value;
    seen.add(key);
    out.done.push(fix);
    // 영수증번호(글자)는 계산에 쓰이지 않아 다시 계산할 함수를 찾지 않는다 — 다른 시트 SUMIF 결과까지 비우지 않게
    if (!fix.text) touched.set(fix.sheet, (touched.get(fix.sheet) ?? new Set()).add(cell.address));
  }
  if (out.done.length) refresh(wb, touched);
  return out;
}

/** ExcelJS가 다시 저장할 때 빠뜨릴 수 있는 개체 (메모·조건부 서식·병합·열 너비는 남는다) */
const OBJECT_PARTS = ["xl/drawings/", "xl/charts/", "xl/pivotTables/", "xl/pivotCache/", "xl/slicers/", "xl/externalLinks/", "xl/ctrlProps/"];

/** zip 안 파일 이름만 (풀지 않음) */
function partNames(data: Uint8Array): string[] {
  const names: string[] = [];
  unzipSync(data, { filter: (f) => (names.push(f.name), false) });
  return names;
}

/** 문서 속성(docProps/app.xml)이 ExcelJS가 모르는 꼴이면 읽다가 멈춘다('company') — 빼고 다시 읽는다. 저장할 때 새로 쓴다 */
export async function loadBook(data: Uint8Array): Promise<ExcelJS.Workbook> {
  const plain = (u: Uint8Array) => u.slice().buffer as ArrayBuffer; // ExcelJS 타입은 ArrayBuffer를 받는다
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(plain(data));
    return wb;
  } catch (e) {
    if (!/company|manager/.test(e instanceof Error ? e.message : "")) throw e;
    const files = unzipSync(data);
    delete files["docProps/app.xml"];
    const again = new ExcelJS.Workbook();
    await again.xlsx.load(plain(zipSync(files)));
    return again;
  }
}

/** 원본 xlsx → 고친 사본. 엑셀이 열 때 함수를 모두 다시 계산하게 한다.
 *  drawings: 그림·도형·차트·피벗·외부 연결이 든 파일 — ExcelJS는 이런 개체를 빼고 저장할 수 있어 화면이 확인하라고 알린다 */
export async function fixedWorkbook(data: ArrayBuffer, fixes: CellFix[]): Promise<FixResult & { blob: Blob | null; drawings: boolean }> {
  const bytes = new Uint8Array(data);
  const drawings = partNames(bytes).some((n) => OBJECT_PARTS.some((p) => n.startsWith(p)));
  const wb = await loadBook(bytes);
  const result = applyFixes(wb, fixes);
  if (!result.done.length) return { ...result, blob: null, drawings };
  wb.calcProperties = { ...wb.calcProperties, fullCalcOnLoad: true };
  const buf = await wb.xlsx.writeBuffer();
  return { ...result, drawings, blob: new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }) };
}

/** '2026 정산서.xlsx' → '2026 정산서 (고침).xlsx' */
export function fixedName(rel: string): string {
  const name = rel.split("/").pop() || "정산서.xlsx";
  return `${name.replace(/\.xlsx$/i, "")} (고침).xlsx`;
}
