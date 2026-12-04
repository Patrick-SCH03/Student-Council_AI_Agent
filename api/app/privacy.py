"""개인정보 결정론적 마스킹 — 프롬프트 지시의 안전망.

LLM에게 "실명을 쓰지 마라"고 지시하지만 지시는 확률적이다. 답변·근거·인용이
사용자에게 나가기 직전에 코드가 한 번 더 지운다.

- 전화번호·계좌번호·이메일: 형식이 정형적이라 정규식으로 잡는다.
- 실명: 운영자가 준 목록(PRIVATE_NAMES 환경변수 또는 private_names.txt)으로
  치환한다. 목록은 저장소에 두지 않는다 — 실명 비노출을 검증하는 코드가
  실명을 공개하는 일이 없도록.
"""

import os
import re
from pathlib import Path

from app.config import DATA_DIR

# 더 긴 숫자 줄의 일부(엑셀 소수 0.0745019283…)는 전화번호가 아니다 — 앞뒤가 숫자면 뺀다
_PHONE = re.compile(r"(?<!\d)01[016789][-.\s]?\d{3,4}[-.\s]?\d{4}(?!\d)")
_ACCOUNT = re.compile(r"(?<!\d)\d{3,6}-\d{2,6}-\d{4,8}(?:-\d{1,4})?(?!\d)")
# 길이를 제한한다 — 무한정이면 스트림 보류 길이보다 긴 이메일의 앞부분이 먼저 나간다
_EMAIL = re.compile(r"[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,4}")
# API 키. 상류 오류 문구(예: Google 403 "Consumer 'api_key:AIza...'")에 키가 그대로 실려 와
# 지표의 오류 사유·대시보드 툴팁에 남은 적이 있다 (2026-10-24). 잘린 앞부분도 지운다.
_API_KEY = re.compile(r"AIza[0-9A-Za-z_\-]{8,}|sk-ant-[0-9A-Za-z_\-]{8,}")
# 주민등록번호·외국인등록번호(뒤 첫 자리 1~8). 동의를 받아도 처리할 수 없는 정보라(개인정보 보호법 제24조의2)
# AI에 보내거나 저장하기 전에 가린다 — 법률 검토 12-03. 계좌번호(하이픈 두 개)보다 먼저 지운다.
_YYMMDD = r"\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])"  # 앞자리가 날짜가 아니면('500000-3000000') 금액·번호다 (리뷰 12-03 M4)
_RRN = re.compile(rf"(?<![\d-]){_YYMMDD}-[1-8]\d{{6}}(?![\d-])")  # 공백 없음 — 아래 스트리밍 보류 규칙(공백 뒤는 확정)을 지킨다

# 들어오는 글(문서·질문)에서만 쓰는 넓은 꼴: '901231 - 1234567'·'901231–1234567'. 공백이 있어 스트리밍 보류 규칙과 맞지 않으므로
# _PATTERNS에는 넣지 않고 tame()·질문 입구에서 먼저 지운다 (리뷰 12-03 — PDF 추출 글은 하이픈 둘레에 공백이 흔하다)
_RRN_LOOSE = re.compile(rf"(?<![\d-]){_YYMMDD}[ \t]?[-‐-―−][ \t]?[1-8]\d{{6}}(?![\d-])(?![ \t]?원)")
RRN_MASK = "(주민등록번호 비공개)"


def hide_rrn(text: str) -> str:
    return _RRN_LOOSE.sub(RRN_MASK, text) if text else text


# 인하대 학번(12 + 입학 연도 두 자리 + 네 자리). 감사보고서 명단에 이름과 함께 실린다(12-05 색인 문서 6개, 39곳).
# 금액은 대개 쉼표가 있거나 뒤에 '원'이 붙는다. 다만 엑셀 셀 값(12300000)과는 겹치므로 _PATTERNS(문서 검토도 거침)에는
# 넣지 않고, 규정 질문이 근거 글을 모델에 넣을 때(graph._format_hits)만 지운다 — 모델이 못 보면 답변·인용에도 못 옮긴다
# 앞뒤는 '숫자가 이어지는' 경우만 뺀다(소수 12201234.5·계좌 110-123-12201234) — 쉼표로 나열한 명단·문장 끝 마침표는 가린다.
# 천 단위 쉼표 금액(12,201,234)은 8자리 연속 숫자가 없어 애초에 안 걸린다.
# 뒤에 금액 단위('원'·'만원'·'천원', 줄바꿈 포함)가 오면 금액이다. 다만 '원' 뒤에 조사가 아닌 한글이 이어지면 이름('원가나')이다
_AMOUNT_UNIT = r"\s?[만천]?원(?:(?![가-힣])|(?=[을이은의과와에씩까으]))"
STUDENT_ID = re.compile(rf"(?<!\d)(?<!\d[.-])12[0-3]\d{{5}}(?!\d)(?![.-]\d)(?!{_AMOUNT_UNIT})")


# '학번:' 꼬리표 바로 뒤 숫자는 자릿수가 틀려도(오타 9자리, 12-05 색인 1곳) 학번이다
_LABELED_ID = re.compile(r"(학번\s{0,3}[:：]?[ \t]{0,3})\d{7,10}(?!\d)")


def hide_student_ids(text: str) -> str:
    """학번을 가린다. 이메일 등 다른 꼴과 겹칠 수 있으니 mask_text 뒤에 부른다."""
    if not text:
        return text
    return STUDENT_ID.sub("(학번 비공개)", _LABELED_ID.sub(r"\1(학번 비공개)", text))


_PATTERNS: list[tuple[re.Pattern, str]] = [
    (_RRN, RRN_MASK),
    (_PHONE, "010-****-****"),
    (_ACCOUNT, "(계좌번호 비공개)"),
    (_EMAIL, "(이메일 비공개)"),
    (_API_KEY, "(API 키 비공개)"),
]

NAME_MASK = "○○○"


def _load_names() -> list[str]:
    raw = os.getenv("PRIVATE_NAMES", "")
    if not raw:
        for path in (
            Path(__file__).resolve().parents[1] / "private_names.txt",
            DATA_DIR / "private_names.txt",
        ):
            if path.exists():
                raw = path.read_text(encoding="utf-8")
                break
    names = {n.strip() for n in re.split(r"[,\n]", raw) if n.strip()}
    # 긴 이름부터 치환해야 "홍길동"이 "홍길"에 먼저 잡히지 않는다
    return sorted(names, key=len, reverse=True)


PRIVATE_NAMES: list[str] = _load_names()
# 이름 매칭은 한 곳에서: 글자 사이 공백을 허용해 "홍 길 동" 같은 변형도 같은 이름으로 본다.
# 검사(find)와 치환(mask)이 다른 기준을 쓰면 검사는 잡고 치환은 놓치는 틈이 생긴다.
_NAME_PATTERNS: list[re.Pattern] = [
    re.compile(r"\s*".join(re.escape(ch) for ch in name)) for name in PRIVATE_NAMES
]

# 스트리밍 보류 규칙: 전화·계좌·이메일·실명은 모두 공백을 포함하지 않는다(전화의
# 구분 공백만 예외이고, 그건 아래 경계 검사가 잡는다). 그러므로 마지막 공백 뒤의
# 토막은 아직 끝나지 않은 패턴일 수 있어 붙들고, 그 앞은 확정으로 내보낸다.
# 고정 길이 보류(32·96자)는 정규식이 허용하는 최대 길이보다 짧아 앞부분이 샜다.
_WS = (" ", "\n", "\t")
_HOLD_MAX = 512  # 공백 없는 토막이 이보다 길면(URL·표) 앞부분은 내보낸다
# 전화번호만 공백으로 나뉠 수 있다("010 1234 5678"). 버퍼 끝이 전화번호의 앞부분이면
# 아직 끝나지 않은 것으로 보고 그 시작점 앞에서 끊는다 (최대 14자 보류).
_PHONE_PREFIX = re.compile(r"01[016789][-.\s]?\d{0,4}[-.\s]?\d{0,4}$")


# 버퍼 끝이 등록 실명의 앞부분('홍', '홍 길 ')이면 다음 조각에서 이름이 완성될 수 있다 — 그 시작점 앞까지만 내보낸다.
# 공백 뒤는 확정이라는 위 규칙만으로는 '홍 길 ' + '동'처럼 띄어 쓴 이름이 조각 경계에서 샜다 (보안 점검 2026-12-02).
def _prefix_pattern(name: str) -> str:
    body = ""
    for ch in reversed(name[1:-1]):
        body = rf"(?:{re.escape(ch)}\s*{body})?"
    return rf"{re.escape(name[0])}\s*{body}"


_NAME_PREFIX: re.Pattern | None = (
    re.compile("(?:" + "|".join(_prefix_pattern(n) for n in PRIVATE_NAMES if len(n) >= 2) + ")$") if PRIVATE_NAMES else None
)

_LONG_WS = re.compile(r"\s{9,}")
MAX_LINE = 2000


def tame(text: str) -> str:
    """사용자 글을 정규식 검사에 넣기 전에 다듬는다 (보안 점검 2026-12-02).

    공백이 9칸 넘게 이어지면 8칸(줄바꿈이 끼어 있으면 빈 줄 하나)으로 줄이고, 2,000자를 넘는 줄은 나눈다.
    공백 반복이 연달아 있는 패턴은 긴 공백 뒤에서 실패할 때 경우의 수가 곱으로 늘고(금액 칸 250칸 2초·500칸 32초 실측),
    한 줄이 아주 길면 줄 단위 패턴이 제곱 시간이 된다 — 문서 한 장으로 서버 전체가 멈춘다(re는 GIL을 놓지 않는다).
    긴 줄은 안쪽 표의 행 사이(' / ') → 칸 사이(' | ') → 공백 순으로 나눈다: 칸 하나에 든 안쪽 표는 행 70개면 2,000자를
    넘는데, 행 가운데를 자르면 그 행의 금액을 못 읽어 합계 검사가 빠진다(틀린 합계 200건 중 13건만 검출, 리뷰 12-02 실측).
    """
    if not text:
        return text
    text = hide_rrn(text)
    text = _LONG_WS.sub(lambda m: "\n\n" if "\n" in m[0] else " " * 8, text)
    if len(text) <= MAX_LINE or all(len(line) <= MAX_LINE for line in text.split("\n")):
        return text
    out: list[str] = []
    for line in text.split("\n"):
        while len(line) > MAX_LINE:
            for sep, start in ((" / ", 1), (" | ", MAX_LINE // 2)):
                at = line.rfind(sep, start, MAX_LINE)
                if at > 0:
                    head, line = line[:at], line[at + len(sep):]
                    break
            else:
                at = line.rfind(" ", MAX_LINE // 2, MAX_LINE)
                at = at + 1 if at > 0 else MAX_LINE
                head, line = line[:at], line[at:]
            out.append(head)
        out.append(line)
    return "\n".join(out)


def brief(e: BaseException) -> str:
    """로그·지표에 남길 오류 한 줄: 예외 종류 + 가린 앞부분. pydantic 오류의 input_value(문서 조각)는 싣지 않는다."""
    return f"{type(e).__name__}: {mask_text(str(e).split('input_value', 1)[0])[:200]}"


def _spans(text: str) -> list[tuple[int, int]]:
    spans = [m.span() for pat, _ in _PATTERNS for m in pat.finditer(text)]
    for pat in _NAME_PATTERNS:
        spans.extend(m.span() for m in pat.finditer(text))
    return spans


def find_private_name(text: str) -> str | None:
    """텍스트에 등록된 실명이 있으면 그 이름을 돌려준다.

    글자 사이 공백 변형("성 보현")도 같은 이름으로 본다 (_NAME_PATTERNS).
    """
    if not text:
        return None
    for name, pat in zip(PRIVATE_NAMES, _NAME_PATTERNS):
        if pat.search(text):
            return name
    return None


def mask_text(text: str) -> str:
    if not text:
        return text
    for pat, repl in _PATTERNS:
        text = pat.sub(repl, text)
    for pat in _NAME_PATTERNS:
        text = pat.sub(NAME_MASK, text)
    return text


def mask_obj(obj):
    """dict/list 안의 모든 문자열을 재귀적으로 마스킹한다 (새 객체 반환)."""
    if isinstance(obj, str):
        return mask_text(obj)
    if isinstance(obj, dict):
        return {k: mask_obj(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [mask_obj(v) for v in obj]
    return obj


class StreamMasker:
    """토큰 스트림용 마스킹. 패턴이 토큰 경계에 걸쳐 도착해도 놓치지 않도록
    꼬리를 붙들어 두고, 확정된 앞부분만 마스킹해 내보낸다."""

    def __init__(self) -> None:
        self._buf = ""

    def feed(self, text: str) -> str:
        self._buf += text
        # 마지막 공백까지가 확정 구간. 공백 없이 너무 길면 상한만큼만 붙든다.
        cut = max(self._buf.rfind(ch) for ch in _WS) + 1
        cut = max(cut, len(self._buf) - _HOLD_MAX)
        if partial := _PHONE_PREFIX.search(self._buf):
            cut = min(cut, partial.start())
        if _NAME_PREFIX is not None and (partial := _NAME_PREFIX.search(self._buf)):
            cut = min(cut, partial.start())
        # 경계를 걸친 일치(공백 구분 전화번호 등)가 있으면 그 시작점까지만 내보낸다
        for start, end in _spans(self._buf):
            if start < cut < end:
                cut = min(cut, start)
        if cut <= 0:
            return ""
        out, self._buf = self._buf[:cut], self._buf[cut:]
        return mask_text(out)

    def flush(self) -> str:
        out, self._buf = self._buf, ""
        return mask_text(out)
