// 화면 안에서 고른 질문을 규정 질문 화면으로 넘긴다.
// 주소(/ask?q=…)만으로는 보내지 않는다 — 남이 만든 링크를 누른 것만으로 질문이 나가지 않게(보안 점검 2026-12-02).
// 메모리에만 두므로 새 탭·바깥 링크로 연 /ask?q=…는 입력칸에 채워지기만 한다.

let pending: string | null = null;

export function handOff(question: string): void {
  pending = question;
}

/** 방금 화면 안에서 넘긴 그 질문인지. 한 번 확인하면 비운다 */
export function takeHandOff(question: string): boolean {
  const ok = pending !== null && pending.trim() === question;
  pending = null;
  return ok;
}
