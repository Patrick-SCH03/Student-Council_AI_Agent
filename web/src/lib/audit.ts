// 감사 대비 자료 점검 — 모두 브라우저 안에서 계산한다 (파일 이름을 서버로 보내지 않음).
// 근거: 중앙감사특별위원회 제출자료 13종 요청 공문(2024).

/** 감사 제출자료 13종과 파일 이름에서 찾을 낱말 */
export const SUBMISSIONS: { id: string; name: string; keywords: string[] }[] = [
  { id: "plan", name: "사업계획서", keywords: ["사업계획", "사업안", "계획서"] },
  { id: "eval", name: "사업평가서", keywords: ["평가서", "사업평가", "결과보고"] },
  { id: "settle", name: "정산서", keywords: ["정산", "결산"] },
  { id: "minutes", name: "회의록·운영일지", keywords: ["회의록", "운영일지", "업무일지", "회의"] },
  { id: "receipts", name: "영수증철", keywords: ["영수증", "전표", "거래명세", "카드매출"] },
  { id: "ledger", name: "금전출납부", keywords: ["출납", "장부", "가계부"] },
  { id: "bank", name: "통장 원본·사본", keywords: ["통장", "거래내역", "계좌", "잔고"] },
  { id: "contract", name: "계약서", keywords: ["계약", "견적"] },
  { id: "pledge", name: "공약평가서", keywords: ["공약"] },
  { id: "publication", name: "간행물", keywords: ["간행물", "카드뉴스", "포스터", "자료집"] },
  { id: "sent", name: "발송공문철", keywords: ["발송", "발신"] },
  { id: "received", name: "수령공문철", keywords: ["수령", "수신", "접수"] },
  { id: "etc", name: "기타", keywords: ["기타", "기구표"] },
];

export function matchSubmissions(fileNames: string[]): Record<string, string[]> {
  const found: Record<string, string[]> = Object.fromEntries(SUBMISSIONS.map((s) => [s.id, []]));
  for (const raw of fileNames) {
    const name = raw.replace(/\s+/g, "");
    if (!name) continue;
    for (const s of SUBMISSIONS) {
      if (s.keywords.some((k) => name.includes(k))) found[s.id].push(raw.trim());
    }
  }
  return found;
}

export type NameWarning = { file: string; reason: string };

const NAME_RULES: [RegExp, string][] = [
  [/ㅅㅂ|ㅆㅂ|시발|씨발|ㅈㄹ|지랄|병신|ㅂㅅ|존나|ㅈㄴ|개새/, "비속어가 있어요 — 감사 처분으로 이어진 전례가 있어요"],
  [/비번|비밀번호|password|passwd|\bpw\b|\bpwd\b/i, "비밀번호로 보이는 내용이 있어요"],
  [/01[016789][-\s.]?\d{3,4}[-\s.]?\d{4}/, "전화번호가 있어요"],
  [/(?<!\d)1\d{7}(?!\d)/, "학번으로 보이는 8자리 숫자가 있어요"],
  [/(?<![\d-])\d{2,6}-\d{2,6}-\d{2,8}(?![\d-])/, "계좌번호로 보이는 숫자가 있어요"],
  [/주민|\d{6}-[1-4]\d{6}/, "주민등록번호로 보이는 내용이 있어요"],
];

export function nameWarnings(fileNames: string[]): NameWarning[] {
  const out: NameWarning[] = [];
  for (const raw of fileNames) {
    const file = raw.trim();
    if (!file) continue;
    // 날짜(2025-11-13, 20251113)는 계좌·학번처럼 보이므로 지우고 검사한다
    const body = file.replace(/(?:19|20)\d{2}[-.]?\d{2}[-.]?\d{2}/g, " ");
    for (const [re, reason] of NAME_RULES) {
      if (re.test(body)) out.push({ file, reason });
    }
  }
  return out;
}

/** 내용까지 점검할 문서: 금액이 들어가는 사업계획서·예산·정산·결산 문서 중 문서 검토가 읽는 형식만, 많아야 8개 */
export const CONTENT_KEYWORDS = ["사업계획", "사업안", "계획서", "예산", "정산", "결산"];
const CONTENT_EXT = [".pdf", ".hwp", ".hwpx", ".docx", ".xlsx"];
export const MAX_CONTENT_FILES = 8;

export function contentTargets<T extends { path: string; size: number }>(files: T[], maxBytes: number): T[] {
  return files
    .filter((f) => {
      const name = f.path.toLowerCase();
      const base = name.split("/").pop() ?? name;
      return (
        CONTENT_EXT.some((e) => base.endsWith(e)) &&
        f.size <= maxBytes &&
        CONTENT_KEYWORDS.some((k) => name.replace(/\s+/g, "").includes(k))
      );
    })
    .slice(0, MAX_CONTENT_FILES);
}
