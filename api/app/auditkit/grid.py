"""표 격자 도우미: 격리 프로세스가 돌려준 칸 목록 → 행렬. 병합 칸은 덮는 범위에 같은 글을 채운다."""

import re
import unicodedata

from app.review.numbers import to_int

_SPACE = re.compile(r"\s+")
MAX_SPAN = 200  # 병합 폭 상한 — 칸 하나가 수만 칸을 덮는 표로 행렬이 부풀지 않게
MAX_CELL = 2000  # 칸 글 상한 — 긴 이름을 difflib 등에 넣어 제곱 시간이 들지 않게 (리뷰 12-03 H1)
MAX_MATRIX = 20_000  # 표 하나의 행×열 상한 — 칸 하나짜리 표가 5,000×60으로 부풀지 않게 (M2)


def squash(text: str) -> str:
    """비교용: 공백을 모두 지우고 NFC로 ('시   기' = '시기', 맥의 자모 이름 = 윈도우 이름)."""
    return _SPACE.sub("", unicodedata.normalize("NFC", text or ""))


def clean(text: str) -> str:
    return _SPACE.sub(" ", text or "").strip()


def matrix(cells: list[list]) -> list[list[str]]:
    """[[col, row, colspan, rowspan, text], ...] → 행렬. 세로 병합은 아래 행에도 같은 글을 넣는다(시기 칸처럼)."""
    if not cells:
        return []
    rows = 1 + max(int(c[1]) + min(max(int(c[3]), 1), MAX_SPAN) - 1 for c in cells)
    cols = 1 + max(int(c[0]) + min(max(int(c[2]), 1), MAX_SPAN) - 1 for c in cells)
    cols = min(cols, 60)
    rows = min(rows, 5000, MAX_MATRIX // cols)
    grid = [[""] * cols for _ in range(rows)]
    for col, row, colspan, rowspan, text in cells:
        col, row = int(col), int(row)
        if row < 0 or col < 0 or row >= rows or col >= cols:
            continue
        value = clean(str(text)[:MAX_CELL])
        grid[row][col] = value
        for dr in range(1, min(max(int(rowspan), 1), MAX_SPAN)):
            if row + dr < rows:
                grid[row + dr][col] = value
    return grid


def amount(text: str) -> int | None:
    """'55,000' · '55,000원' · '-5,000'(환불) → 정수. 숫자 밖의 글이 섞이면 금액으로 보지 않는다('1만원쯤')."""
    t = clean(text)
    if not t:
        return None
    n = to_int(t)
    if n is None:
        return None
    rest = re.sub(r"[\d,\s원₩\\-]", "", t)
    if rest:
        return None
    return -n if re.match(r"^[₩\\]?\s*-", t) else n


# 받침 있는 숫자: 0(영) 1(일) 3(삼) 6(육) 7(칠) 8(팔) — 2·4·5·9는 받침 없음
_DIGIT_FINAL = {"0": True, "1": True, "3": True, "6": True, "7": True, "8": True}


def _final(word: str) -> int | None:
    """끝 글자의 받침: None 없음, 8 ㄹ, 그 밖 양수. 한글·숫자가 아니면 None."""
    for ch in reversed(word.strip(" ’'\")」』")):
        if "가" <= ch <= "힣":
            f = (ord(ch) - 0xAC00) % 28
            return f or None
        if ch.isdigit():
            return 1 if _DIGIT_FINAL.get(ch) else None
        if ch.isalpha():
            return None
    return None


def josa(word: str, pair: str) -> str:
    """'이/가'·'은/는'·'을/를'·'과/와'·'이에요/예요'·'으로/로' 중 받침에 맞는 쪽."""
    with_final, without = pair.split("/")
    f = _final(word)
    if pair == "으로/로":
        return "로" if f in (None, 8) else "으로"
    return with_final if f else without
