// Word·엑셀 파일 내려받기. 무거운 생성 라이브러리는 버튼을 누를 때만 불러온다(첫 화면 용량을 늘리지 않게).

import { todayKst } from "../format.ts";
import type { Block } from "./blocks.ts";
import type { Issue, ProjectSummary } from "../settle.ts";

export type FileSpec = { label: string; name: string; make: () => Promise<Blob> };

/** 파일 이름에 쓸 수 없는 글자를 빼고 날짜를 붙인다: '간식드리미 사업계획서_2026-11-28.docx'.
 *  date(YYYY-MM-DD)를 주면 오늘 대신 그 날짜 — 회의일·시행일·효력 발생일처럼 문서가 가진 날짜가 있을 때 */
export function fileName(base: string, ext: "docx" | "xlsx", today = new Date(), date?: string | null): string {
  const day = isoDay(date) ?? todayKst(today);
  const safe =
    base
      .replace(/[\\/:*?"<>|]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 70) || "문서";
  return `${safe}_${day}.${ext}`;
}

/** '2026-03-07'·'2026. 3. 7.'·'2026/3/7' → '2026-03-07'. 없는 날짜(13월·31일 없는 달)나 다른 글이면 null */
export function isoDay(text?: string | null): string | null {
  const m = text?.trim().match(/^(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})\s*[.일]?(?:\s*\([월화수목금토일]\))?$/);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const real = new Date(Date.UTC(y, mo - 1, d));
  if (real.getUTCFullYear() !== y || real.getUTCMonth() !== mo - 1 || real.getUTCDate() !== d) return null;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** '기구 주제 문서종류' 꼴 이름 (총회 자료 파일들이 쓰는 순서). 길면 주제를 줄이고, 그래도 길면 기구를 빼서 문서 종류는 꼭 남긴다 */
export function docName(kind: string, subject = "", org = "", max = 60): string {
  const clean = (t: string) => t.replace(/\s+/g, " ").trim();
  const [k, s, o] = [clean(kind), clean(subject), clean(org)];
  const join = (...parts: string[]) => parts.filter(Boolean).join(" ");
  const len = (t: string) => [...t].length;
  if (len(join(o, s, k)) <= max) return join(o, s, k);
  const room = max - len(join(o, k)) - 1;
  if (room >= 6) return join(o, [...s].slice(0, room).join("").trim(), k);
  return join([...s].slice(0, Math.max(0, max - len(k) - 1)).join("").trim(), k);
}

/** 인하대 마크(public/emblem.png). 못 불러오면 마크 없이 만든다 */
async function emblem(): Promise<Uint8Array | undefined> {
  try {
    const res = await fetch("/emblem.png");
    return res.ok ? new Uint8Array(await res.arrayBuffer()) : undefined;
  } catch {
    return undefined;
  }
}

export async function wordBlob(blocks: Block[]): Promise<Blob> {
  const [{ docxBlob }, mark] = await Promise.all([import("./docx.ts"), emblem()]);
  return docxBlob(blocks, { emblem: mark });
}

export async function excelBlob(unit: string, summary: ProjectSummary[], issues: Issue[]): Promise<Blob> {
  const { settleXlsxBlob } = await import("./xlsx.ts");
  return settleXlsxBlob(unit, summary, issues);
}

export function word(base: string, blocks: () => Block[], date?: string | null): FileSpec {
  return { label: "Word로 받기", name: fileName(base, "docx", new Date(), date), make: () => wordBlob(blocks()) };
}

export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
