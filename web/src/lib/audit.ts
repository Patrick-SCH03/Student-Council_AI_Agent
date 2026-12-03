// 감사 자료 파일 이름 위생 — 브라우저 안에서만 계산한다 (파일 이름을 서버로 보내지 않음).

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
    let phone = false;
    for (const [re, reason] of NAME_RULES) {
      if (!re.test(body)) continue;
      if (reason.startsWith("계좌") && phone) continue; // 010-1234-5678은 전화번호로 한 번만
      phone ||= reason.startsWith("전화");
      out.push({ file, reason });
    }
  }
  return out;
}
