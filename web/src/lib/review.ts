// 문서 검토 API 클라이언트. 서버는 파일·결과를 저장하지 않는다 — 확인한 표와 원문 텍스트를 화면이 들고 다닌다.
// 예외: 계정이 '개선에 쓰도록 허락'했으면(로그인 뒤 한 번 묻는 선택 동의) 서버가 가명 처리본을 보관하고, 확인 표에서 고친 값을 contributionId로 붙인다.

import { postJson, request } from "./http";
import type { BudgetDoc, Extracted, Finding, Fix } from "./review-model";

export * from "./review-model";

export function extractFile(file: File, signal?: AbortSignal): Promise<Extracted> {
  return request(
    // 파일 이름은 URL이 아니라 헤더로 — URL은 서버 접속 기록에 남는다 (법률 검토 12-03)
    "/api/review/extract",
    {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream", "X-File-Name": encodeURIComponent(file.name) },
      body: file,
      signal,
    },
    "문서를 읽지 못했어요. 잠시 후 다시 시도해 주세요.",
  );
}

export async function checkDoc(doc: BudgetDoc, source: Finding[], contributionId: number | null = null): Promise<Finding[]> {
  const out = await postJson<{ findings: Finding[] }>(
    "/api/review/check",
    { doc, source, contribution_id: contributionId },
    "점검하지 못했어요. 잠시 후 다시 시도해 주세요.",
  );
  return out.findings;
}

/** 점검 사항 하나를 고치는 방법 (AI, 누를 때만 — 하루 횟수 제한) */
export function fetchFix(finding: Finding, doc: BudgetDoc, text: string, others: Finding[]): Promise<Fix> {
  return postJson<Fix>("/api/review/fix", { finding, doc, text, others: others.slice(0, 30) }, "고치는 방법을 만들지 못했어요. 잠시 후 다시 시도해 주세요.");
}

export async function fetchNotes(doc: BudgetDoc, text: string, findings: Finding[]): Promise<Finding[]> {
  const out = await postJson<{ notes: Finding[] }>("/api/review/notes", { doc, text, findings }, "규정 메모를 만들지 못했어요.");
  return out.notes;
}
