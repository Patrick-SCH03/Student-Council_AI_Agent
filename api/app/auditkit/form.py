"""감사 자료 양식(한글·워드) → 전체·세부 사업계획서 및 평가서, 영수증철, 공약평가서 → 메뉴얼 규칙 점검.

LLM을 쓰지 않는다: '10.1 ~ 12.1'을 날짜로 고쳐 읽으면 형식 오류가 숨는다. 표는 격자(빈 칸·병합 유지)로 받는다.
기준: 소프트웨어융합대학 감사특별위원회 '26-1 정기감사 메뉴얼'과 '감사 자료 양식' (2026-06-29). 전 단과대 공통 양식이다.
"""

import difflib
from datetime import date
import re
from collections import Counter

from pydantic import BaseModel, Field

from app.auditkit.grid import amount, clean, josa, matrix, squash
from app.review.models import Finding

MANUAL = "정기감사 메뉴얼 1)·3)"

DETAIL_FIELDS = ("기획의도", "사업내용", "사업평가", "개선방향")
PLEDGE_FIELDS = ("기획의도", "공약내용", "이행계획", "이행내용", "평가", "추후이행방향및개선방향")
SOURCES = ("자치비", "기금", "과사지원금", "학과지원금", "지원금", "학생회비", "교비", "이월금", "중앙지원금", "후원금", "참가비")
SHORT_CONTENT = 60  # 사업내용이 이보다 짧으면 구체성 확인 (메뉴얼: 무엇을 몇 개, 진행 과정)
# 상한 (리뷰 12-03 H1·M2): 사업·표 수, 문서 전체 행렬 칸 수. 넘으면 앞부분만 읽고 truncated로 알린다
MAX_ITEMS = 300
MAX_BOOK_ROWS = 500
MAX_DOC_CELLS = 400_000
MAX_MATCH_NAME = 200  # difflib에 넣는 이름 길이 상한
TOTAL_WORDS = {"합계", "계", "소계", "총계", "총합계"}


Spot = tuple[int, int]  # (행, 열) — 표 격자 안 칸 위치. 고친 Word 만들기(form_fix)만 쓰고 응답에는 싣지 않는다


class PlanRow(BaseModel):
    no: int
    period: str = ""
    name: str = ""
    schedule: str = ""
    rating: str = ""
    at: int = Field(default=-1, exclude=True)  # 표 격자의 행


class Detail(BaseModel):
    name: str = ""
    period: str = ""
    fields: dict[str, str] = Field(default_factory=dict)
    block: int = Field(default=-1, exclude=True)
    name_at: Spot | None = Field(default=None, exclude=True)
    period_at: Spot | None = Field(default=None, exclude=True)
    field_at: dict[str, Spot] = Field(default_factory=dict, exclude=True)


class ReceiptRow(BaseModel):
    no: str = ""
    source: str = ""
    amount: int | None = None
    amount_text: str = ""
    at: int = Field(default=-1, exclude=True)


class ReceiptBook(BaseModel):
    number: int | None = None
    name: str = ""
    rows: list[ReceiptRow] = Field(default_factory=list, max_length=500)
    block: int = Field(default=-1, exclude=True)
    head: int = Field(default=0, exclude=True)  # 표 안 머리줄 행 — 위쪽 행은 표 안에 넣은 '1. 사업명' 제목
    titled: bool = Field(default=False, exclude=True)  # 제목을 표 첫 줄에서 읽었다
    no_col: int = Field(default=0, exclude=True)
    title_raw: str = Field(default="", exclude=True)  # '1. 사업명' 꼴이 아닌 제목


class Pledge(BaseModel):
    name: str = ""
    empty: list[str] = Field(default_factory=list)
    block: int = Field(default=-1, exclude=True)


class AuditForm(BaseModel):
    overview: list[PlanRow] = Field(default_factory=list, max_length=300)
    overview_found: bool = False  # 표는 있는데 줄이 비었을 수 있다
    rating_column: bool = False  # 전체 표에 평가(별) 칸이 있는가 — 총회 양식은 '비고'다
    details: list[Detail] = Field(default_factory=list, max_length=300)
    receipts: list[ReceiptBook] = Field(default_factory=list, max_length=300)
    pledges: list[Pledge] = Field(default_factory=list, max_length=300)
    year: int | None = None  # 문서에서 가장 많이 쓴 연도 — 고칠 시기 예시에 쓴다
    truncated: bool = False  # 표·사업이 너무 많아 앞부분만 읽었다
    overview_block: int = Field(default=-1, exclude=True)
    overview_cols: dict[str, int] = Field(default_factory=dict, exclude=True)  # period·name·schedule·rating → 열


# ---------------------------------------------------------------- 읽기

_ROMAN = r"(?:Ⅰ|Ⅱ|Ⅲ|Ⅳ|Ⅴ|Ⅵ|Ⅶ|Ⅷ|Ⅸ|Ⅹ|IⅤ|IV|IX|VI{0,3}|I{1,3}|X)"
_HEADING = re.compile(rf"^{_ROMAN}\s?[.．]\s?(\S.{{0,60}})$")
_ROMAN_ANY = re.compile(rf"(?:^|\s){_ROMAN}\s?[.．]\s")
_BOOK_TITLE = re.compile(r"^(\d{1,3})\s?[.)．]\s?(.{1,80})$")
_YEAR = re.compile(r"(20\d{2})\s?(?:년|[.\-/])")


def _section(title: str) -> str:
    s = squash(title)
    if "영수증" in s:
        return "receipts"
    if "공약" in s:
        return "pledges"
    if "사업계획" in s or ("사업" in s and "평가서" in s):
        return "plan"
    return "other"


def _headings(block: dict) -> list[str]:
    """제목으로 볼 글: 문단, 또는 글이 든 칸이 셋 이하인 작은 표(제목을 표 안에 두는 문서가 있다)."""
    if "p" in block:
        texts = [block["p"]]
    else:
        texts = [clean(str(c[4])) for c in block["t"] if clean(str(c[4]))]
        if len(texts) > 3 or sum(map(len, texts)) > 120:
            return []
    return [clean(t) for t in texts if t]


_DETAIL_PREFIX = re.compile(r"^(?:사업\s*명\s*[:：]\s*)?[■□●○◆◇▶►•·*\-]*\s*(?:[(（]?\d{1,3}\s*[.)）．]\s*)?")


def _detail_name(text: str) -> str:
    """세부 표 사업명 '1. 개강총회'·'(개강총회)'·'■ 개강총회'·'사업명: 개강총회' → '개강총회' (파일럿 12-03)"""
    return _unwrap(_DETAIL_PREFIX.sub("", clean(text), count=1)) or clean(text)


def _unwrap(name: str) -> str:
    name = clean(name)
    if len(name) > 2 and name[0] in "(（[" and name[-1] in ")）]":
        name = name[1:-1].strip()
    return name


def _label(text: str) -> str:
    return squash(text).replace("(", "").replace(")", "")


def parse_form(blocks: list[dict]) -> AuditForm:
    form = AuditForm()
    section = "other"
    seen_plan = False
    last_title = ""  # 영수증철 표 바로 앞의 '2. 사업명'
    budget = MAX_DOC_CELLS
    for index, block in enumerate(blocks):
        grid = matrix(block["t"]) if "t" in block else []
        budget -= sum(len(r) for r in grid)
        if budget < 0:
            form.truncated = True
            break
        kind = _table_kind(grid) if grid else ""
        for text in [] if kind else _headings(block):
            if len(_ROMAN_ANY.findall(" " + text)) >= 2:
                continue  # 목차 한 줄
            m = _HEADING.match(text)
            if m:
                section = _section(m[1])
                seen_plan = seen_plan or section == "plan"
            elif section == "plan" and re.match(r"^\d\s?[.．]\s?.*(전체|세부)", text):
                pass
            if not re.match(r"^[(（]?\s*단위", text):  # '(단위: 원)'은 제목과 표 사이에 끼어도 제목을 지우지 않는다
                last_title = text
        if kind and max(len(form.details), len(form.receipts), len(form.pledges)) >= MAX_ITEMS:
            form.truncated = True
            break
        if kind == "overview" and not form.overview:
            _read_overview(grid, form)
            form.overview_block = index
        elif kind == "detail" and (section in ("plan", "other") or not seen_plan):
            form.details.append(_read_detail(grid).model_copy(update={"block": index}))
        elif kind == "receipt":
            form.receipts.append(_read_book(grid, last_title).model_copy(update={"block": index}))
        elif kind == "pledge":
            form.pledges.append(_read_pledge(grid).model_copy(update={"block": index}))
    years = Counter(int(y) for b in form.details for y in _YEAR.findall(b.period))
    form.year = years.most_common(1)[0][0] if years else None
    return form


def _book_head(grid: list[list[str]]) -> int | None:
    """영수증철 표의 머리줄 — 제목을 표 첫 줄(병합 칸)에 넣는 문서가 있어 앞 세 줄에서 찾는다 (파일럿 12-03)"""
    for i, row in enumerate(grid[:3]):
        head = [squash(c) for c in row]
        if any("분류번호" in c for c in head) and any("금액" in c for c in head):
            return i
    return None


def _table_kind(grid: list[list[str]]) -> str:
    head = [squash(c) for c in grid[0]]
    if any("시기" in c for c in head) and any("사업명" in c for c in head):
        return "overview"
    if _book_head(grid) is not None:
        return "receipt"
    labels = {_label(row[0]) for row in grid if row}
    if len(labels & {"공약내용", "이행계획", "이행내용"}) >= 2:
        return "pledge"
    if "시기" in labels and len(labels & {"기획의도", "사업내용", "사업평가", "개선방향"}) >= 2:
        return "detail"
    return ""


def _read_overview(grid: list[list[str]], form: AuditForm) -> None:
    head = [squash(c) for c in grid[0]]

    def col(*words: str) -> int | None:
        return next((i for i, h in enumerate(head) if any(w in h for w in words)), None)

    period, name, schedule, rating = col("시기"), col("사업명"), col("일정"), col("평가")
    form.overview_found = True
    form.rating_column = rating is not None
    form.overview_cols = {k: v for k, v in (("period", period), ("name", name), ("schedule", schedule), ("rating", rating)) if v is not None}
    for at, row in enumerate(grid[1:], 1):
        if len(form.overview) >= MAX_ITEMS:
            form.truncated = True
            break
        get = lambda i: row[i] if i is not None and i < len(row) else ""  # noqa: E731
        if not get(name) and not get(schedule) and not (get(rating) and "★" in get(rating)):
            continue  # 빈 줄 (양식의 남는 칸)
        form.overview.append(PlanRow(no=len(form.overview) + 1, period=get(period), name=get(name),
                                     schedule=get(schedule), rating=get(rating), at=at))


def _value(row: list[str]) -> str:
    """'라벨 | 값(여러 칸 병합)' → 값. 같은 줄의 다른 라벨(담당자)은 무시한다."""
    rest = [c for c in row[1:] if c]
    return rest[0] if rest else ""


def _value_col(row: list[str]) -> int:
    """_value가 읽은 칸의 열 — 비었으면 라벨 바로 옆 칸"""
    return next((i for i, c in enumerate(row) if i and c), 1)


def _read_detail(grid: list[list[str]]) -> Detail:
    detail = Detail()
    first = [c for c in grid[0] if c]
    if len(set(first)) == 1 and _label(first[0]) not in ("시기", *DETAIL_FIELDS):
        detail.name = _detail_name(first[0])
        detail.name_at = (0, next(i for i, c in enumerate(grid[0]) if c))
    for r, row in enumerate(grid):
        label = _label(row[0]) if row else ""
        if label == "사업명":
            detail.name = _detail_name(_value(row))
            detail.name_at = (r, _value_col(row))
        elif label == "시기":
            detail.period = _value(row)
            detail.period_at = (r, _value_col(row))
        elif label in DETAIL_FIELDS:
            detail.fields[label] = _value(row)
            detail.field_at[label] = (r, _value_col(row))
    for f in DETAIL_FIELDS:
        detail.fields.setdefault(f, "")
    return detail


def _read_book(grid: list[list[str]], title: str) -> ReceiptBook:
    book = ReceiptBook()
    h = _book_head(grid) or 0
    above = {clean(c) for row in grid[:h] for c in row if clean(c)}
    if len(above) == 1 and _BOOK_TITLE.match(next(iter(above))):
        title = next(iter(above))  # 표 첫 줄에 넣은 '1. 사업명'
        book.titled = True
    book.head = h
    m = _BOOK_TITLE.match(clean(title))
    if m:
        book.number, book.name = int(m[1]), _unwrap(m[2])
    elif title and not _HEADING.match(clean(title)) and len(clean(title)) <= 80:
        book.title_raw = clean(title)  # '■ 개강총회'처럼 번호 없는 제목도 고친 Word에 남긴다 (리뷰 M6)
    grid = grid[h:]
    head = [squash(c) for c in grid[0]]
    i_no = next((i for i, h in enumerate(head) if "분류" in h), 0)
    i_src = next((i for i, h in enumerate(head) if "구분" in h or "출처" in h), None)
    i_amt = next((i for i, h in enumerate(head) if "금액" in h), None)
    book.no_col = i_no
    for at, row in enumerate(grid[1:MAX_BOOK_ROWS + 1], h + 1):
        get = lambda i: row[i] if i is not None and i < len(row) else ""  # noqa: E731
        src, amt = get(i_src), get(i_amt)
        if not src and not amt:
            continue  # 번호만 미리 적힌 빈 줄
        if any(squash(c) in TOTAL_WORDS for c in row[: i_amt if i_amt is not None else len(row)]):
            continue  # 표 끝 '합계' 줄은 지출이 아니다
        book.rows.append(ReceiptRow(no=get(i_no), source=src, amount=amount(amt), amount_text=amt, at=at))
    return book


def _read_pledge(grid: list[list[str]]) -> Pledge:
    first = [c for c in grid[0] if c]
    name = _unwrap(first[0]) if len(set(first)) == 1 else ""
    if name in ("공약 명", "공약명"):
        name = ""
    empty = [row[0] for row in grid[1:] if row and _label(row[0]) in PLEDGE_FIELDS and not _value(row)]
    return Pledge(name=name, empty=empty)


# ---------------------------------------------------------------- 점검

_DOW = r"(?: ?\([월화수목금토일]\))?"
_DATE = rf"\d{{4}}년 ?\d{{1,2}}월 ?\d{{1,2}}일{_DOW}"
_PERIOD_OK = re.compile(rf"{_DATE}(?: ?[~∼\-] ?(?:\d{{4}}년 ?)?(?:\d{{1,2}}월 ?)?\d{{1,2}}일{_DOW})?")
_MONTH = re.compile(r"\d{1,2} ?월")
_FULL_DATE = re.compile(r"(\d{4})년 ?(\d{1,2})월 ?(\d{1,2})일")
_DASHES = re.compile(r"[～〜–—]")


def _period_ok(p: str) -> bool:
    """형식이 맞고, 적힌 날짜가 실제로 있는 날이어야 한다 ('2026년 13월 45일'은 틀림)"""
    if not _PERIOD_OK.fullmatch(p):
        return False
    try:
        for y, mo, d in _FULL_DATE.findall(p):
            date(int(y), int(mo), int(d))
    except ValueError:
        return False
    return True
_NUMS = re.compile(r"\d{1,4}")


def _f(code: str, level: str, title: str, detail: str = "", where: str = "") -> Finding:
    return Finding(code=code, level=level, title=title, detail=detail, basis=MANUAL, where=where[:200])


# 날짜 하나: (연도 구분자)? 월 구분자 일 — '9월 5일 18시'·'11월 3일 1차'처럼 숫자가 더 붙으면 날짜로 보지 않는다 (리뷰 M1)
_ONE_DATE = re.compile(
    r"(?:(\d{4}|\d{2})\s?(?:년|[.\-/])\s?)?(\d{1,2})\s?(?:월|[.\-/])\s?(\d{1,2})\s?(?:일|\.)?\s?(?:\([월화수목금토일]\))?"
)


def _example(period: str, year: int | None) -> str:
    """'2026.09.07~2026.09.18' → '2026년 9월 7일 ~ 2026년 9월 18일'. 연도가 없으면 문서의 연도로. 못 바꾸면 빈 글."""
    parts = re.split(r"\s?[~∼]\s?", clean(period))
    if not 1 <= len(parts) <= 2:
        return ""
    out = []
    for p in parts:
        m = _ONE_DATE.fullmatch(p.strip())
        if not m or (not m[1] and not year):
            return ""
        if m[1] and len(m[1]) == 2 and int(m[1]) < 20:
            return ""  # '10.1.5'는 2010년이 아니다 — 두 자리 연도는 20 이상만 (리뷰 N5)
        y, mo, d = (int(m[1]) if m[1] else year), int(m[2]), int(m[3])
        y = y + 2000 if y < 100 else y
        try:
            date(y, mo, d)
        except ValueError:
            return ""
        if not 2000 <= y <= 2100:
            return ""
        out.append(f"{y}년 {mo}월 {d}일")
    return " ~ ".join(out)


def _stars(text: str) -> tuple[int, int, int]:
    text = text.replace("\ufe0f", "")  # ⭐️의 변형 선택자
    filled = text.count("★") + text.count("⭐")
    empty = text.count("☆")
    other = len(re.sub(r"[★☆⭐\s]", "", text))
    return filled, empty, other


def check_form(form: AuditForm) -> list[Finding]:
    out: list[Finding] = []
    if form.overview_found and not form.overview:
        out.append(_f("form-overview-empty", "보완 필요", "전체 사업계획서 및 평가서 표가 비었어요",
                      "한 일(사업)을 시기 순으로 한 줄씩 적어요."))
    elif not form.overview:
        out.append(_f("form-no-overview", "보완 필요", "전체 사업계획서 및 평가서 표를 찾지 못했어요",
                      "‘시기 | 사업명 | 일정 | 평가’ 머리줄이 있는 표가 필요해요. 감사 자료 양식의 표를 그대로 써 주세요."))
    elif not form.rating_column:
        out.append(_f("form-no-rating", "보완 필요", "전체 사업계획서에 평가 칸이 없어요",
                      "감사 자료 양식의 전체 표는 ‘시기 | 사업명 | 일정 | 평가(☆☆☆☆☆)’예요. 총회 양식(비고 칸)이 아니라 감사 양식으로 옮겨 써 주세요."))

    names = [r.name for r in form.overview]
    keys = [squash(n) for n in names]
    key_set = set(keys)
    key_no = {k: i + 1 for i, k in reversed(list(enumerate(keys)))}  # 같은 이름이면 앞 번호
    short = [n for n in names if len(n) <= MAX_MATCH_NAME]

    def close_to(name: str) -> str | None:
        if len(name) > MAX_MATCH_NAME:
            return None
        hit = difflib.get_close_matches(name, short, n=1, cutoff=0.4)
        return hit[0] if hit else None
    months: list[int] = []
    for r in form.overview:
        where = f"{r.no}. {r.name or '(사업명 없음)'}"
        if not r.name:
            out.append(_f("form-overview-blank", "보완 필요", f"전체 사업계획서 {r.no}번째 줄에 사업명이 없어요", where=where))
        if not r.schedule:
            out.append(_f("form-overview-blank", "보완 필요", f"‘{r.name or r.no}’의 일정이 비었어요", where=where))
        p = clean(r.period)
        if not p:
            out.append(_f("form-overview-month", "보완 필요", f"‘{r.name}’의 시기가 비었어요", "시기는 ‘10월’처럼 월로 적어요.", where))
        elif not _MONTH.fullmatch(p):
            out.append(_f("form-overview-month", "보완 필요", f"‘{r.name}’의 시기를 월로 적어 주세요",
                          f"지금 적힌 값: ‘{p}’. 전체 사업계획서는 ‘10월’처럼 월별로 나눠 적어요(상시 사업은 시작한 달).", where))
        else:
            months.append(int(_NUMS.findall(p)[0]))
        if form.rating_column:
            filled, empty, other = _stars(r.rating)
            if not clean(r.rating):
                out.append(_f("form-rating", "보완 필요", f"‘{r.name}’의 평가가 비었어요", "별 5개 기준(★★★★☆)으로 적어요.", where))
            elif other or filled + empty != 5:
                out.append(_f("form-rating", "보완 필요", f"‘{r.name}’의 평가를 별 5개 기준으로 적어 주세요",
                              f"지금 적힌 값: ‘{clean(r.rating)}’. 예: ★★★★☆", where))
            elif filled == 0:
                out.append(_f("form-rating", "보완 필요", f"‘{r.name}’의 평가 별을 채우지 않았어요",
                              "양식의 ☆☆☆☆☆ 그대로예요. 채운 별(★)로 평가를 적어요.", where))
    if months and any(((b - months[0]) % 12) < ((a - months[0]) % 12) for a, b in zip(months, months[1:])):
        out.append(_f("form-overview-order", "보완 필요", "전체 사업계획서의 사업이 일정 순이 아니에요",
                      "사업은 시기(월) 순으로 적고, 세부 사업계획서도 같은 순서로 적어요."))
    dup = [n for n, c in Counter(k for k in keys if k).items() if c > 1]
    if dup:
        out.append(_f("form-overview-dup", "확인 필요", "전체 사업계획서에 같은 사업명이 두 번 있어요",
                      "영수증 폴더·정산서의 사업번호를 가르기 어려워요. 회차를 붙여 이름을 다르게 해 주세요.", ", ".join(dup)))

    # 세부 ↔ 전체
    detail_keys = [squash(d.name) for d in form.details]
    detail_set = set(detail_keys)
    near: set[str] = set()
    if form.overview and not form.details:
        out.append(_f("form-no-details", "보완 필요", "세부 사업계획서 및 평가서를 찾지 못했어요",
                      "전체 표의 사업마다 ‘시기 · 기획의도 · 사업내용 · 사업평가 · 개선방향’ 표가 있어야 해요."))
    for i, d in enumerate(form.details, 1):
        if not d.name:
            out.append(_f("form-detail-name", "보완 필요", f"세부 사업계획서 {i}번째 표에 사업명이 없어요",
                          "표 맨 윗줄에 전체 사업계획서와 같은 사업명을 적어요."))
        elif keys and squash(d.name) not in key_set:
            close = close_to(d.name)
            if close:
                near.add(squash(close))  # 이름이 흔들린 것 — 같은 사업에 '세부가 없어요'를 또 내지 않는다 (파일럿 12-03)
            hint = (f" 전체 표의 ‘{close}’{josa(close, '과/와')} 같은 사업이면 이름을 똑같이 맞춰 주세요." if close
                    else " 전체 사업계획서에도 이 사업을 적어 주세요.")
            out.append(_f("form-detail-unknown", "보완 필요", f"세부 사업 ‘{d.name}’{josa(d.name, '이/가')} 전체 사업계획서에 없어요",
                          "세부 사업명은 전체 사업계획서의 사업명과 똑같아야 해요." + hint, d.name))
    if form.details:
        for r in form.overview:
            if r.name and squash(r.name) not in detail_set and squash(r.name) not in near:
                out.append(_f("form-detail-missing", "보완 필요", f"‘{r.name}’의 세부 사업계획서가 없어요",
                              "전체 사업계획서의 사업마다 세부 사업계획서 및 평가서를 하나씩 적어요.", r.name))
        common = [k for k in keys if k in detail_set]
        order = [k for k in detail_keys if k in key_set]
        if common and order != common[: len(order)] and sorted(set(order)) == sorted(set(common)):
            out.append(_f("form-detail-order", "보완 필요", "세부 사업계획서 순서가 전체 사업계획서와 달라요",
                          "세부 사업계획서도 전체 표와 같은 일정 순으로 적어요."))
    for d in form.details:
        label = d.name or "(사업명 없음)"
        p = _DASHES.sub("~", clean(d.period))
        if not p:
            out.append(_f("form-detail-period", "보완 필요", f"‘{label}’의 시기가 비었어요", "예: ‘2026년 6월 29일’", label))
        elif (head := _PERIOD_OK.match(p)) and _period_ok(head[0]) and p[head.end():].strip():
            out.append(_f("form-detail-period", "보완 필요", f"‘{label}’의 시기 칸에는 날짜만 적어 주세요",
                          f"지금 적힌 값: ‘{p}’. ‘{head[0]}’까지만 남기고, 시각·기간 설명은 사업내용에 적어요.", label))
        elif not _period_ok(p):
            ex = _example(p, form.year)
            out.append(_f("form-detail-period", "보완 필요", f"‘{label}’의 시기 형식을 고쳐 주세요",
                          f"지금 적힌 값: ‘{p}’. 세부 사업계획서의 시기는 ‘2026년 6월 29일’ 형식으로 적어요"
                          + (f" — 예: ‘{ex}’." if ex else "(기간이면 ‘2026년 10월 1일 ~ 2026년 11월 30일’). 없는 날짜(11월 31일 등)가 있는지도 봐 주세요."), label))
        empty = [f for f in DETAIL_FIELDS if not clean(d.fields.get(f, ""))]
        if empty:
            out.append(_f("form-detail-empty", "보완 필요", f"‘{label}’의 {', '.join(empty)} 칸이 비었어요",
                          "감사는 세부 사업계획서를 판단 기준으로 써요. 빈 칸 없이 채워 주세요.", label))
        content = clean(d.fields.get("사업내용", ""))
        if content and len(content) < SHORT_CONTENT:
            out.append(_f("form-detail-short", "확인 필요", f"‘{label}’의 사업내용이 짧아요",
                          "사업 개요와 진행 과정을 구체적으로 적어요. 상품을 줬다면 무엇을 몇 개 줬는지도 적어요.", content))

    # 영수증철
    for book in form.receipts:
        filled = [r for r in book.rows if r.source or r.amount_text]
        label = f"{book.number}. {book.name}" if book.number else (book.name or "(제목 없음)")
        if not book.name or book.name in ("사업명",):
            out.append(_f("receipt-title", "보완 필요", "영수증철 표 위에 ‘사업번호. 사업명’이 없어요",
                          "예: ‘1. 소프트웨어융합대학 여론조사’ — 영수증 폴더·파일 번호와 같은 번호를 써요.", label))
        elif keys:
            k = squash(book.name)
            if k not in key_set:
                close = close_to(book.name)
                out.append(_f("receipt-name", "보완 필요", f"영수증철 ‘{book.name}’{josa(book.name, '이/가')} 전체 사업계획서에 없어요",
                              "영수증철의 사업명도 전체 사업계획서와 똑같이 적어요."
                              + (f" ‘{close}’{josa(close, '이면/면')} 이름을 맞춰 주세요." if close else ""), label))
            elif book.number is not None and book.number != key_no[k]:
                out.append(_f("receipt-number", "확인 필요", f"영수증철 ‘{book.name}’의 사업번호가 {book.number}번이에요",
                              f"전체 사업계획서에서는 {key_no[k]}번째 사업이에요. 사업번호는 폴더 이름·영수증 파일 이름(‘번호-분류번호’)과 같아야 해요.", label))
        if not filled:
            out.append(_f("receipt-empty", "확인 필요", f"영수증철 {label} 표가 비었어요",
                          "지출이 없는 사업이면 표를 지우고, 있으면 분류번호·구분·지출 금액을 채워요.", label))
            continue
        nos = [r.no for r in filled]
        if [str(int(n)) if n.isdigit() else n for n in nos] != [str(i) for i in range(1, len(filled) + 1)]:
            out.append(_f("receipt-seq", "보완 필요", f"영수증철 {label}의 분류번호가 1부터 차례가 아니에요",
                          f"지금 적힌 번호: {', '.join(n or '(빈칸)' for n in nos[:12])}. 분류번호는 영수증 파일 이름 ‘사업번호-분류번호’에 그대로 쓰여요.", label))
        for r in filled:
            at = f"{label} · 분류번호 {r.no or '?'}"
            if not r.source:
                out.append(_f("receipt-source", "보완 필요", f"{at}의 구분(자금출처)이 비었어요", "‘자치비’·‘기금’처럼 어느 돈으로 냈는지 적어요.", at))
            elif not any(s in squash(r.source) for s in SOURCES):
                out.append(_f("receipt-source", "확인 필요", f"{at}의 구분 ‘{r.source}’", "구분에는 자금출처(자치비·기금 등)를 적어요.", at))
            if r.amount is None:
                out.append(_f("receipt-amount", "보완 필요", f"{at}의 지출 금액을 읽지 못했어요",
                              f"‘{r.amount_text or '(빈칸)'}’ — 숫자로 적어요(예: 55,000).", at))

    for p in form.pledges:
        if p.empty:
            out.append(_f("pledge-empty", "확인 필요", f"공약평가서 ‘{p.name or '(공약명 없음)'}’의 {', '.join(p.empty)} 칸이 비었어요", where=p.name))
    return out
