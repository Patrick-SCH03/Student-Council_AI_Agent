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


def polish(markdown: str) -> str:
    """최종 답변 마크다운의 문체를 고친다. 후속 질문 블록(<followups>)도 같은 규칙."""
    if not markdown:
        return markdown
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


def polish_text(text: str) -> str:
    """검토·감사 카드의 한 덩어리 글(reasoning·recommendation). 문장을 지우지는 않고 바꿔 쓰기만 한다."""
    return "\n".join(_fix_line(line) for line in text.split("\n")) if text else text
