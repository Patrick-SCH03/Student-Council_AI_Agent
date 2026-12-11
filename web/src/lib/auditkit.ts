// 정기감사 대비 API 클라이언트. 파일 이름은 보내지 않는다(확장자만) — 이름에 개인 이름이 있을 수 있다.
// 서버는 원본·결과를 저장하지 않는다. 명단·통장 사본은 서버로 보내지 않는다(화면이 고르지 않음).

import type { CardLog, FolderIndex } from "./auditkit-model.ts";
import { request } from "./http.ts";
import type { Finding, Fix } from "./review-model.ts";

export * from "./auditkit-model.ts";

export type AuditForm = {
  overview: { no: number; period: string; name: string; schedule: string; rating: string }[];
  overview_found: boolean;
  rating_column: boolean;
  details: { name: string; period: string; fields: Record<string, string> }[];
  receipts: { number: number | null; name: string; rows: { no: string; source: string; amount: number | null; amount_text: string }[] }[];
  pledges: { name: string; empty: string[] }[];
  year: number | null;
};
export type Settlement = { title: string; budget: unknown[]; totals: unknown[]; txns: unknown[]; has_budget: boolean; has_txns: boolean; truncated: boolean };
export type Receipt = { total: number | null; date: string; store: string; readable: boolean; mock?: boolean };

export type { CellFix } from "./settle-fix.ts";
export type { FormDraft } from "./form-fix.ts";
type ReadOut = {
  form?: AuditForm;
  settle?: Settlement;
  card?: CardLog;
  findings: Finding[];
  fixes?: import("./settle-fix.ts").CellFix[];
  draft?: import("./form-fix.ts").FormDraft | null;
};

/** 세부 표 칸 하나의 초안 — 메모(사실)와 다른 칸 글을 보내 문장으로 다듬는다. 숫자는 보낸 글에 있는 것만 돌아온다 */
/** 점검 사항 하나를 고치는 방법 (AI, 누를 때만 — 하루 횟수 제한). 자료는 점검 때 받은 구조를 그대로 보낸다 */
export function fixFinding(
  body: { finding: Finding; others: Finding[]; form: AuditForm | null; settle: Settlement | null },
  signal?: AbortSignal,
): Promise<Fix> {
  return request(
    "/api/audit-kit/fix",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal },
    "고치는 방법을 만들지 못했어요. 잠시 후 다시 시도해 주세요.",
  );
}

export function draftField(
  body: { name: string; period: string; field: string; fields: Record<string, string>; notes: string },
  signal?: AbortSignal,
): Promise<{ text: string; mock: boolean }> {
  return request(
    "/api/audit-kit/draft",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal },
    "초안을 만들지 못했어요. 잠시 후 다시 시도해 주세요.",
  );
}

export function readKitFile(type: "form" | "settle" | "card", ext: string, data: Blob, signal?: AbortSignal): Promise<ReadOut> {
  return request(
    `/api/audit-kit/read?type=${type}&ext=${encodeURIComponent(ext)}`,
    { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: data, signal },
    "파일을 읽지 못했어요. 잠시 후 다시 시도해 주세요.",
  );
}

export function readReceipt(image: Blob, signal?: AbortSignal): Promise<Receipt> {
  return request(
    "/api/audit-kit/receipt",
    { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: image, signal },
    "영수증을 읽지 못했어요.",
  );
}

export async function contentQuestions(form: AuditForm, signal?: AbortSignal): Promise<Record<string, string[]>> {
  const details = form.details
    .filter((d) => d.name.trim() && (d.fields["사업내용"] ?? "").trim())
    .slice(0, 30)
    .map((d) => ({ name: d.name.slice(0, 200), content: (d.fields["사업내용"] ?? "").slice(0, 3000), evaluation: (d.fields["사업평가"] ?? "").slice(0, 2000) }));
  if (!details.length) return {};
  const out = await request<{ questions: Record<string, string[]> }>(
    "/api/audit-kit/content",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ details }), signal },
    "사업내용을 점검하지 못했어요.",
  );
  return out.questions;
}

export type CrossBody = {
  form: AuditForm | null;
  settle: Settlement | null;
  card: CardLog | null;
  folders: FolderIndex[];
  ocr: { id: string; total: number | null; date: string }[];
};

export async function crossCheck(body: CrossBody, signal?: AbortSignal): Promise<Finding[]> {
  const out = await request<{ findings: Finding[] }>(
    "/api/audit-kit/cross",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal },
    "자료끼리 대조하지 못했어요.",
  );
  return out.findings;
}

/** 영수증 사진을 긴 변 1568px JPEG로 줄인다 (모델이 그 이상은 줄여 읽는다 — 보내는 양·비용만 는다) */
export async function shrinkImage(blob: Blob): Promise<Blob> {
  const MAX = 1568;
  try {
    const bmp = await createImageBitmap(blob);
    const scale = Math.min(1, MAX / Math.max(bmp.width, bmp.height));
    if (scale === 1 && blob.size <= 1_500_000) {
      bmp.close();
      return blob;
    }
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    const out = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/jpeg", 0.85));
    return out ?? blob;
  } catch {
    return blob; // 줄이지 못하면 원본 (서버가 5MB·형식을 다시 본다)
  }
}
