// 행정 서식 작성의 양식 목록 — 화면 탭(app/write/page.tsx)과 관리자 패널 기능 이름(tool-labels.ts)이 같이 쓴다.
// id는 서버 app/usage.py WRITE_FORMS와 같아야 한다(회귀 테스트가 대조). file: 받는 파일 종류.

export const WRITE_FORMS = [
  { id: "payment", label: "지급 확인서", file: "Word" },
  { id: "incident", label: "경위서", file: "Word" },
  { id: "change", label: "예산 변경 사유서", file: "Word" },
  { id: "letter", label: "공문", file: "Word" },
  { id: "appoint", label: "사령 공고", file: "Word" },
  { id: "pledge", label: "결의서", file: "Word" },
  { id: "meeting", label: "회의 공고", file: "Word" },
  { id: "scholar", label: "봉사장학금 공개", file: "Word" },
  { id: "settle", label: "정산표", file: "엑셀" },
  { id: "minutes", label: "회의록 정리", file: "Word" },
] as const;

export type WriteFormId = (typeof WRITE_FORMS)[number]["id"];
