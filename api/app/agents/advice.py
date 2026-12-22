"""꼬리 질문 답의 '해야 할 일'에서 앞 답변이 이미 안내한 항목을 빼는 안전망.

검토·감사 단계는 대화 이력 없이 독립 질의만 보므로, 꼬리 질문마다 같은 권장을 새로 낸다. 종합 단계에
앞 답변의 할 일 목록(<previous_advice>)을 주고 빼라고 해도 effort low에서는 '공식 공지 채널에도 함께 게시'가
말만 바꿔 턴마다 되풀이됐다(2026-12-13, 사용자가 "다른 건 다 지켰으면 문제없잖아요"라고 되물은 대화).
프롬프트만으로 막히지 않아 코드로 거른다. 새 할 일을 지우는 쪽이 더 나쁘므로 두 경우만, 보수적으로 지운다:
① 앞 항목과 거의 같은 글 — 두 글자씩 겹침 Dice 0.8 이상, 양쪽 모두 조각 8개 이상, 숫자·조항 번호가 같고
   '다시·변경·않·없' 같은 말이 한쪽에만 있지 않고, 낱말을 바꿔치기하지 않았을 때(조사를 뗀 낱말이 양쪽에 서로
   없는 것이 하나씩이라도 있으면 새 할 일 — 집행 전/후, 사본/원본, 금액·기한만 바뀐 할 일).
② '다른 곳에도 올리라'는 권장 — 첫 문장에서 올릴 곳에 '에도·외에'가 바로 붙거나 '다른/여러 채널' 꼴이고, 기한·
   조항·확인·삭제·'반드시·해야·규정에 따라'가 없을 때(의무 공고·점검 안내는 남긴다). 앞 답변도 같은 꼴의 권장을
   했을 때만 지운다. 끝에 괄호로 붙인 근거 조항은 떼고 본다 — 모델이 채널을 정하지 않은 조항을 권장 끝에 달아
   되풀이가 남았다(2026-12-22). 대신 올릴 것(소집 공고·사령·결산 등)이 앞 할 일에 없던 것이면 새 의무로 보고 남긴다.
요약·정리·체크리스트 요청이면 앞 할 일을 다시 적는 게 답이므로 거르지 않는다(graph에서 판단).
"""

import re

_HEAD = re.compile(r"^[ \t]{0,3}(?:#{2,4}[ \t]{0,3}|\*\*)해야 할 일(?:\*\*)?[ \t]{0,3}(?:\([^)\n]{0,20}\))?[ \t]{0,3}:?[ \t]*$")
_NEXT = re.compile(r"^[ \t]{0,3}(?:#{1,4}[ \t]|<followups>|\*{0,2}후속[ \t]?질문|\*\*[^*\n]{1,20}\*\*[ \t]*:?[ \t]*$)")
_RULE_LINE = re.compile(r"^[ \t]*(?:[-*_][ \t]*){3,}$")
_DONE = re.compile(r"[.다요)][ \t]*$")  # 문장이 끝난 항목
_TOP = re.compile(r"^[ \t]?(?:(\d{1,2})([.)])|[-*])[ \t]+(.+)$")  # 최상위 항목 — 들여쓰기 0~1칸만
_ENDINGS = re.compile(r"하시기 바랍니다|시기 바랍니다|하는 것이 안전합니다|것이 안전합니다|할 수 있습니다|합니다|입니다|바랍니다")
_NOT_WORD = re.compile(r"[^\w가-힣]+")
_NUMBERS = re.compile(r"\d[\d,.]*")
_TURN_WORDS = ("다시", "변경", "바뀐", "않", "없", "아니", "별도", "따로", "대신", "추가")
SAME = 0.8
MIN_GRAMS = 8
_PREV_LIMIT = 30   # 이력은 클라이언트가 보낸다 — 비교 횟수를 묶어 이벤트 루프를 오래 붙잡지 않는다
_ITEM_CHARS = 300
_NEW_LIMIT = 20

_ALSO_PLACE = re.compile(
    r"(?:채널|게시판|계정|SNS|홈페이지|경로|단체 ?채팅방|단톡방?|게시물)[ \t]?(?:등[ \t]?)?(?:에도|외에)|"
    r"(?:다른|여러)[ \t](?:[가-힣]{1,4}[ \t])?(?:채널|곳|경로|게시판|매체)"
)
_POST = re.compile(r"게시(?!판|물)|올리|올려")
_DUTY = re.compile(
    r"\d+[ \t]?일|제[ \t]?\d+[ \t]?조|확인(?!할[ \t]?수|이[ \t]?가능|하기[ \t]?쉬)|삭제|내리|내려|캡처|반드시|해야|회칙|세칙|규정|규칙|내규(?!를|와|,|·)|에 따라|"
    r"의무(?![가는][ \t]?아니)"
)
# 문장 끝 괄호 인용 '(구성 시점, 「…」 제18조제3항)'. 기한이 든 괄호는 의무이므로 떼지 않는다
_CITE_TAIL = re.compile(
    r"[ \t]?\((?![^()\n]{0,150}(?:\d[ \t]?(?:일|시간|주)|까지))(?=[^()\n]{0,150}(?:제[ \t]?\d+[ \t]?조|같은 (?:조|세칙|회칙)))[^()\n]{1,150}\)[ \t]*\.?[ \t]*$"
)
_PUBLISH = re.compile(r"게시(?!판|물)|게재|공개|공고|올리|올려")
_POSTED = re.compile(
    r"소집|개회|총회|선거|후보|당선|투표|결과|사령|기구표|내규|예산|결산|감사|처분|회의록|의결|명단|장학|재정|사업안|계획서|보고서|영수증"
)
_FIRST_SENTENCE = re.compile(r"^.*?(?:[.!?](?=[ \t]|$)|$)")
_PARTICLE = re.compile(r"(?:에서|에게|으로|부터|까지|에도|을|를|이|가|은|는|에|로|와|과|도|의)$")


def _lines(text: str) -> list[str]:
    return (text or "").replace("\r\n", "\n").split("\n")


def _section(lines: list[str]) -> tuple[int, int] | None:
    """첫 '해야 할 일' 섹션의 (제목 줄, 끝 줄 다음) 위치."""
    start = next((i for i, ln in enumerate(lines) if _HEAD.match(ln)), None)
    if start is None:
        return None
    end = start + 1
    while end < len(lines) and not _NEXT.match(lines[end]):
        end += 1
    return start, end


def todo_items(answer: str, cut: bool = False) -> list[str]:
    """답변의 '해야 할 일' 최상위 항목 글. cut이면 끝이 잘렸을 수 있는 답이라, 문장이 안 끝난 마지막 항목은 버린다."""
    lines = _lines(answer)
    span = _section(lines)
    if not span:
        return []
    items = [m.group(3).strip()[:_ITEM_CHARS] for ln in lines[span[0] + 1 : span[1]] if (m := _TOP.match(ln))]
    if cut and items and not _DONE.search(items[-1]):
        items.pop()
    return items


def _grams(text: str) -> set[str]:
    t = _NOT_WORD.sub("", _ENDINGS.sub(" ", text))
    return {t[i:i + 2] for i in range(len(t) - 1)}


def _words(text: str) -> set[str]:
    """어미·조사를 뗀 낱말 — 바꿔치기(집행 전/후, 사본/원본)를 알아보는 데만 쓴다."""
    out = set()
    for w in _NOT_WORD.sub(" ", _ENDINGS.sub(" ", text)).split():
        w = _PARTICLE.sub("", w) if len(w) > 1 else w
        if w:
            out.add(w)
    return out


def _also_post(text: str) -> bool:
    first = _CITE_TAIL.sub("", _FIRST_SENTENCE.match(text.strip()).group(0))
    return bool(_ALSO_PLACE.search(first) and _POST.search(first) and not _DUTY.search(first))


class _Prev:
    __slots__ = ("text", "grams", "words", "numbers", "turns", "also", "posted")

    def __init__(self, text: str):
        self.text = text
        self.grams = _grams(text)
        self.words = _words(text)
        self.numbers = sorted(_NUMBERS.findall(text))
        self.turns = {w for w in _TURN_WORDS if w in text}
        self.also = _also_post(text)
        self.posted = set(_POSTED.findall(_CITE_TAIL.sub("", text))) if _PUBLISH.search(text) else set()


def _prepare(previous: list[str]) -> list[_Prev]:
    seen: list[str] = []
    for p in previous:
        p = (p or "").strip()[:_ITEM_CHARS]
        if p and p not in seen:
            seen.append(p)
    return [_Prev(p) for p in seen[-_PREV_LIMIT:]]


def _same(item: str, grams: set[str], prev: _Prev) -> bool:
    if len(grams) < MIN_GRAMS or len(prev.grams) < MIN_GRAMS:
        return False
    if sorted(_NUMBERS.findall(item)) != prev.numbers:
        return False
    if {w for w in _TURN_WORDS if w in item} != prev.turns:
        return False
    if 2 * len(grams & prev.grams) / (len(grams) + len(prev.grams)) < SAME:
        return False
    words = _words(item)
    return not (_unmatched(words, prev.words) and _unmatched(prev.words, words))  # 한쪽에만 낱말이 더 있는 것만 같은 할 일


_AUX = {"주", "것", "등", "더", "수", "해"}


def _unmatched(a: set[str], b: set[str]) -> set[str]:
    """a에서 b에 짝이 없는 낱말 — 활용형(확인/확인해)은 앞부분이 같으면 짝으로 본다."""
    return {w for w in a - b if w not in _AUX
            and not any(len(min(w, x, key=len)) >= 2 and (w.startswith(x) or x.startswith(w)) for x in b)}


def is_repeat(item: str, previous: list[str]) -> bool:
    return _is_repeat(item, _prepare(previous))


def _is_repeat(item: str, prev: list[_Prev]) -> bool:
    item = item[:_ITEM_CHARS]
    grams = _grams(item)
    if any(_same(item, grams, p) for p in prev):
        return True
    if not (_also_post(item) and any(p.also for p in prev)):
        return False
    return set(_POSTED.findall(_CITE_TAIL.sub("", item))) <= set().union(*(p.posted for p in prev))


def drop_repeated(markdown: str, previous: list[str]) -> tuple[str, int]:
    """'해야 할 일'에서 앞 답변이 이미 안내한 최상위 항목(딸린 들여쓴 줄 포함)을 지우고 번호를 다시 매긴다.

    항목이 하나도 안 남으면 제목과 항목 줄만 빼고, 항목이 아닌 문단은 남긴다(그때는 제목도 둔다).
    돌려주는 값: (고친 글, 지운 항목 수).
    """
    prev = _prepare(previous)
    if not prev or not markdown:
        return markdown, 0
    crlf = "\r\n" in markdown
    lines = _lines(markdown)
    span = _section(lines)
    if not span:
        return markdown, 0
    start, end = span
    body = lines[start + 1 : end]
    # 최상위 항목마다 딸린 줄을 묶는다 — 들여쓴 줄, 빈 줄 뒤 들여쓴 줄, 빈 줄 없이 바로 이어진 줄(마크다운의 게으른 이어짐)
    blocks: list[tuple[str | None, list[str]]] = []  # (항목 글 또는 None=항목 아님, 줄들)
    for ln in body:
        m = _TOP.match(ln)
        if m:
            blocks.append((m.group(3).strip(), [ln]))
        elif blocks and blocks[-1][0] is not None and (
            ln.startswith(("  ", "\t")) or not ln.strip() or blocks[-1][1][-1].strip()
        ):
            blocks[-1][1].append(ln)
        else:
            blocks.append((None, [ln]))
    checked = dropped = 0
    kept: list[tuple[str | None, list[str]]] = []
    for text, block in blocks:
        if text is not None and checked < _NEW_LIMIT:
            checked += 1
            if _is_repeat(text, prev):
                dropped += 1
                if not block[-1].strip():  # 지운 항목 끝의 빈 줄은 다음 글과의 간격이므로 남긴다
                    kept.append((None, [""]))
                continue
        kept.append((text, block))
    if not dropped:
        return markdown, 0
    has_items = any(t is not None for t, _ in kept)
    others = [ln for t, b in kept if t is None for ln in b if ln.strip() and not _RULE_LINE.match(ln)]
    out_body: list[str] = []
    first = next((m.group(1) for t, b in blocks if t is not None and (m := _TOP.match(b[0])) and m.group(1)), "1")
    n = int(first) - 1
    for text, block in kept:
        if text is not None:
            m = _TOP.match(block[0])
            if m.group(1):
                n += 1
                block = [re.sub(r"^([ \t]?)\d{1,2}([.)])", rf"\g<1>{n}\2", block[0], count=1)] + block[1:]
        out_body.extend(block)
    # 빈 줄이 겹치지 않게
    squeezed: list[str] = []
    for ln in out_body:
        if not ln.strip() and squeezed and not squeezed[-1].strip():
            continue
        squeezed.append(ln)
    if not has_items and not others:
        head = lines[:start]
        while head and not head[-1].strip():
            head.pop()
        rest = lines[end:]
        result = head + ([""] + rest if rest else [])
    else:
        result = lines[: start + 1] + squeezed + lines[end:]
    text = "\n".join(result)
    if markdown.endswith(("\n", "\r\n")) and not text.endswith("\n"):
        text += "\n"
    return (text.replace("\n", "\r\n") if crlf else text), dropped
