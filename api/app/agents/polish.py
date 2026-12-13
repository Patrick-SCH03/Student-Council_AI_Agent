"""답변 문체 안전망 — prompts.STYLE_RULE을 모델이 가끔 어기는 것을 코드로 고친다.

평가(2026-12-05)에서 같은 질문을 여러 번 돌리면 1~3회에 한 번 명령형('~하십시오')이나 내부 구조를 드러내는 말
('두 분석', '감사 분석')이 새어 나왔다. 프롬프트 문구를 더 늘려도 확률만 줄 뿐이라 마지막에 고친다.

- '~십시오'는 '~시기 바랍니다'로 바꾼다 (STYLE_RULE이 권하는 꼴).
- 바꿔 쓸 수 있는 내부 용어는 그 말만 고친다('감사 분석' → '감사 기록', 문장 앞 '규정 검토 결과,'는 뺀다).
- 남은 것('두 분석이 같습니다', '규정 검토 측은 …') 문장은 그 문장만 지운다. 결론 첫 줄이 통째로 비게 되면
  지우지 않는다(답이 사라지는 쪽이 더 나쁘다). 굵게(**)가 짝이 안 맞게 되면 줄을 그대로 두고, 다른 줄이
  통째로 비면 줄을 지운다.
- 제목 줄(#)과 인용(「」·따옴표 안 규정 원문)은 건드리지 않는다.
"""
import re

_IMPERATIVE = re.compile(r"(?<=[가-힣])십시오(?=[\s.,:;!?~()」\"'*…]|$)", re.M)
_REPLACE = (
    (re.compile(r"(?:감사(?:보고서)? )?분석에 따르면"), "감사 기록에 따르면"),
    (re.compile(r"감사 분석"), "감사 기록"),
    (re.compile(r"(?:^|(?<=[.!?] ))규정 검토 결과,?\s+"), ""),  # '규정 검토 결과를 보고합니다'(조사)는 그대로
    # '감사위원회에 제공된 자료'·'학교로부터 제공된 자료'는 실제 표현이라 그대로
    (re.compile(r"(?<!에 )(?<!게 )(?<!터 )(?<!서 )(?<!이 )(?<!가 )제공된 (규정|문서|자료)"), r"검토한 \1"),
)
# 문장째 지우는 것 — 내부 구조를 말하는 꼴만 좁게 ('찬반 두 의견이 맞서면'·'규정 검토 결과를 보고'는 실제 내용)
_LEAK = re.compile(
    r"두 분석|두 (?:판단|의견)(?:이|은|의)? ?(?:모두 |서로 )?(?:다르|갈리|일치|같)|규정 검토 (?:측|분석)|에이전트"
)
_QUOTED = re.compile(r"(「[^」]*」|\"[^\"]*\"|“[^”]*”|‘[^’]*’|'[^'\n]*')")
_BOUNDARY = re.compile(r"(?<!\d)[.!?][*_\"”」’)]*\s+")  # '2024. 3. 5.'의 숫자 뒤 점은 문장 끝이 아니다
_LIST_HEAD = re.compile(r"\s*(?:[-*]\s+|\d+\.\s+|>\s*)?")


def _outside_quotes(text: str, pattern: re.Pattern) -> bool:
    return bool(pattern.search(_QUOTED.sub("", text)))


def _fix_line(line: str) -> str:
    """제목이 아닌 한 줄: 인용 밖의 명령형·바꿔 쓸 내부 용어를 고친다."""
    parts = _QUOTED.split(line)  # 홀수 칸이 인용 — 규정 원문은 그대로
    for i in range(0, len(parts), 2):
        part = _IMPERATIVE.sub("시기 바랍니다", parts[i])
        for pat, repl in _REPLACE:
            part = pat.sub(repl, part)
        parts[i] = part
    return "".join(parts)


def _sentences(body: str) -> list[str]:
    cuts = [m.end() for m in _BOUNDARY.finditer(body)]
    return [body[a:b] for a, b in zip([0, *cuts], [*cuts, len(body)]) if body[a:b].strip()]


def _drop_leaks(line: str, keep_first: bool) -> str:
    """내부 구조를 말하는 문장만 뺀다. 남는 게 없으면 빈 문자열."""
    if not _outside_quotes(line, _LEAK):
        return line
    head = _LIST_HEAD.match(line).group(0)
    sentences = _sentences(line[len(head):])
    kept = [s for s in sentences if not _outside_quotes(s, _LEAK)]
    if not kept:
        return line if keep_first else ""  # 결론 첫 줄이 통째로 사라지게 두지 않는다
    out = head + "".join(kept).rstrip()
    return out if out.count("**") % 2 == 0 else line  # 굵게 짝이 깨지면 손대지 않는다


# '### 처분 내역'은 기록 조회 질문에만 쓰는데(COORDINATOR_SYSTEM), 운영 답변 28건(2026-12-08~10) 중 3건이 절차 질문에
# '해당 없음'·'평가가 아니므로 처분 내역은 없습니다'만 담은 섹션을 붙였다. 그런 메타 문장뿐인 섹션만 지운다 —
# '확인한 감사보고서에서 처분 기록을 찾지 못했습니다'·'감사 대상이 아니어서 처분 기록이 없습니다'처럼 기록 조회의
# 답인 문장은 남긴다 — '아니므로'는 질문·문의·조회 자체를 가리킬 때만 메타 문장으로 본다.
# 반복은 모두 상한을 두고 줄 길이도 먼저 자른다(겹치는 무한 반복이 이어지면 긴 줄에서 3차 백트래킹이 났다).
_EMPTY_SANCTIONS = re.compile(
    # '해당 없음 (금액 기준 조회이며 위반 사항이 확인되지 않았습니다.)'처럼 괄호 설명이 붙기도 한다(2026-12-11 확인)
    r"[-*]?[ \t]{0,3}(?:해당[ \t]?(?:사항[ \t]?)?없(?:음|습니다)\.?(?:[ \t]{0,2}\([^()\n]{0,100}\))?"
    r"|[^\n]{0,60}(?:질문|문의|조회)[^\n]{0,30}아니(?:므로|어서)[^\n]{0,40}없습니다)\.?[ \t]{0,3}"
)
_SANCTIONS_HEAD = re.compile(r"#{2,4}[ \t]{0,3}처분 내역")
# 기록 조회가 아닌 질문(절차·행위)에는 '관련 처분 사례는 확인되지 않았습니다'도 빈 섹션이다(2026-12-11 '권한대행은 어떻게
# 정하나요'). 기록 조회 질문에서는 이 문장이 답이므로 record=False일 때만 지운다.
# 실제 내역을 함께 적은 줄('환수 처분을 받은 사례는 있으나 … 확인되지 않았습니다', '견책 1건이 있었고 다른 기록은
# 찾지 못했습니다')은 빈 줄로 보지 않는다 — 있다는 서술·처분 이름·학기 표기·'다른/외에'가 있으면 남긴다
_SANCTION_PRESENT = (
    r"있었|있으나|있으며|있고|있습니다|받았|받은|외에|그 밖|다른|\d{2}-\d|"
    r"견책|정직|해임|집행정지|강등|경고|시정|주의|환수|변상|반납|박탈|사과|징계|반환"
)
_NO_SANCTION_FOUND = re.compile(
    rf"(?![^\n]{{0,160}}(?:{_SANCTION_PRESENT}))"
    r"[-*]?[ \t]{0,3}[^\n]{0,60}(?:처분|사례|기록)[^\n]{0,40}(?:확인되지 않았|찾지 못했|없었|없습니다|없음)[^\n]{0,20}"
)


def _drop_empty_sanctions(markdown: str, record: bool = True) -> str:
    def empty(line: str) -> bool:
        line = line.strip()
        if len(line) > 160:
            return False
        return bool(_EMPTY_SANCTIONS.fullmatch(line) or (not record and _NO_SANCTION_FOUND.fullmatch(line)))

    lines = markdown.split("\n")
    out: list[str] = []
    i = 0
    while i < len(lines):
        if _SANCTIONS_HEAD.fullmatch(lines[i].strip()):
            j = i + 1
            while j < len(lines) and not lines[j].lstrip().startswith(("#", "<followups>")):
                j += 1
            body = [ln for ln in lines[i + 1 : j] if ln.strip()]
            if body and all(empty(ln) for ln in body):
                i = j  # 섹션째(뒤 빈 줄 포함) 건너뛴다
                continue
        out.append(lines[i])
        i += 1
    return "\n".join(out)


def polish(markdown: str, record: bool = True) -> str:
    """최종 답변 마크다운의 문체를 고친다. 후속 질문 블록(<followups>)도 같은 규칙.

    record: 기록 조회 질문인지 — 아니면 '처분 사례는 확인되지 않았습니다'뿐인 처분 내역 섹션도 지운다.
    """
    if not markdown:
        return markdown
    markdown = _drop_empty_sanctions(markdown, record)
    out: list[str] = []
    first = False  # 결론의 첫 문장이 아직 안 나왔다
    for line in markdown.split("\n"):
        stripped = line.strip()
        if stripped.startswith("#"):
            first = stripped.startswith("### 결론")
            out.append(line)
            continue
        if not stripped:
            out.append(line)
            continue
        fixed = _drop_leaks(_fix_line(line), keep_first=first)
        first = False
        if fixed.strip():
            out.append(fixed)
        # 내부 구조를 말하는 문장뿐인 줄(목록 항목·문단)은 지운다
    return "\n".join(out)


class StreamPolisher:
    """스트리밍 토큰용: 명령형 '~십시오'만 바로 고친다. 끝나면 화면이 polish한 final_markdown으로 바꿔 끼운다.

    privacy.StreamMasker는 대개 공백까지 끊어 내보내지만 실명 앞부분·긴 토막에서는 낱말 가운데서도 끊는다 — 조각 끝의
    '십'·'십시'·'십시오'는 다음 글자를 볼 때까지 붙든다. 여러 낱말에 걸친 바꿔 쓰기(감사 분석 등)와 문장 지우기는 조각
    경계에서 틀릴 수 있어 하지 않는다. 「」 인용은 조각을 넘어 열려 있을 수 있어 열린 수를 들고 다니되, polish()처럼
    줄 단위로 본다(닫히지 않은 「가 답 끝까지 고치기를 끄지 않게).
    """

    _TAIL = re.compile(r"[가-힣]?십(?:시오?)?$")  # 앞 글자도 함께 — _IMPERATIVE가 앞 글자가 한글인지 본다

    def __init__(self) -> None:
        self._open = 0  # 이 줄에서 아직 닫히지 않은 「
        self._tail = ""

    def _fix(self, text: str) -> str:
        out: list[str] = []
        for piece in re.split(r"([「」\n])", text):
            if piece == "\n":
                self._open = 0
            elif piece == "「":
                self._open += 1
            elif piece == "」":
                self._open = max(0, self._open - 1)
            elif not self._open:
                parts = _QUOTED.split(piece)
                parts[::2] = [_IMPERATIVE.sub("시기 바랍니다", p) for p in parts[::2]]
                piece = "".join(parts)
            out.append(piece)
        return "".join(out)

    def feed(self, text: str) -> str:
        text = self._tail + (text or "")
        held = self._TAIL.search(text)
        cut = held.start() if held else len(text)
        self._tail = text[cut:]
        return self._fix(text[:cut]) if cut else ""

    def flush(self) -> str:
        """남은 꼬리 — 답이 여기서 끝나므로 '십시오'로 끝나면 고친다."""
        tail, self._tail = self._tail, ""
        return self._fix(tail) if tail else ""


def polish_text(text: str) -> str:
    """검토·감사 카드의 한 덩어리 글(reasoning·recommendation). 문장을 지우지는 않고 바꿔 쓰기만 한다."""
    return "\n".join(_fix_line(line) for line in text.split("\n")) if text else text
