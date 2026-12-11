"""감사 자료 양식 → 고친 Word를 만들 재료: 읽은 표(칸 배치 그대로)와 '어느 칸을 무엇으로' 고칠지.

한글(.hwp) 원본은 고쳐 쓸 수 없어 화면이 이 표들로 새 .docx를 만든다 — 표지·목차·표 밖 글은 옮기지 않는다.
답이 정해진 것만 고친다(LLM 없음). 사업명처럼 비슷한 이름으로 바꾸는 것은 얼마나 닮았는지 보고 기본 선택을 정한다.
- 전체 표의 시기 → 'N월', 평가 → 별 5칸(★★★★☆), 세부 표의 시기 → '2026년 6월 29일' 꼴
- 세부 표·영수증철의 사업명 → 전체 표의 사업명, 영수증철 분류번호 → 1부터 차례
- 세부 표 순서 → 전체 표 순서, 세부 표가 없는 사업 → 빈 세부 표 추가
영수증철 사업번호(폴더 이름과 이어짐)와 전체 표 순서는 기본으로 바꾸지 않는다.
"""

import difflib
import re

from pydantic import BaseModel, Field

from app.auditkit.form import (
    _DASHES, _HEADING, _MONTH, _PERIOD_OK, _ROMAN_ANY, DETAIL_FIELDS, MAX_MATCH_NAME, SHORT_CONTENT, AuditForm, _example,
    _period_ok, _stars, clean, squash,
)
from app.auditkit.grid import MAX_SPAN

MAX_EDITS = 300
MAX_ROWS = 600  # 표 하나에서 옮기는 행 상한
MAX_COLS = 60
MAX_CELLS = 50_000  # 문서 전체에서 옮기는 칸 상한 — 넘으면 고친 Word를 만들지 않는다 (리뷰 L3: 작은 파일이 큰 응답이 되지 않게)
DRAFT_CELL = 20_000  # 칸 글 상한 — 점검용 격자(MAX_CELL 2,000자)보다 넉넉히, 긴 사업내용이 잘리지 않게 (리뷰 M5)
SURE = 0.8  # 이름 닮음이 이 이상이면 기본으로 고른다


class DCell(BaseModel):
    col: int
    span: int = 1
    rows: int = 1  # 세로 병합 — 아래 행에는 이 칸이 없다
    text: str = ""


class DTable(BaseModel):
    kind: str  # overview | detail | receipt | pledge
    cols: int
    rows: list[list[DCell]]
    title: str = ""  # 영수증철: 표 위 제목 그대로 ('1. 사업명'·'■ 개강총회')
    title_no: str = ""  # 영수증철 제목의 사업번호 — 고치기는 번호와 이름을 따로 바꾼다 (리뷰 M3)
    title_name: str = ""
    name: str = ""  # 세부 표: 사업명
    optional: str = ""  # 이 고치기를 골랐을 때만 넣는 표 (빠진 세부 표)
    section: str = ""  # 표가 든 장 제목('Ⅰ. 사업계획서 및 평가서') — 고친 Word에 그대로 둔다
    slots: dict[str, tuple[int, int]] = Field(default_factory=dict)  # 세부 표: 칸 이름(시기·기획의도…) → (행, 열) — 화면이 초안을 넣는다
    needs: list[str] = Field(default_factory=list)  # 세부 표: 비었거나 짧은 칸
    rank: int | None = None  # 세부 표: 전체 표에서 이 사업의 차례 (이름이 맞지 않으면 없음)


class Change(BaseModel):
    table: int
    row: int = -1  # -1 = 표 제목(영수증철) — col 0은 사업번호, 1은 사업명
    col: int = -1
    before: str = ""
    after: str = ""


class FormEdit(BaseModel):
    id: str
    code: str  # 어느 점검 결과를 고치는지
    title: str
    detail: str = ""
    on: bool = True
    changes: list[Change] = Field(default_factory=list)
    order: list[int] = Field(default_factory=list)  # 세부 표 순서 — 기본 선택으로 고쳤을 때 (화면은 고른 대로 rank로 다시 정렬)
    rank: int | None = None  # 세부 사업명 고치기: 고치면 이 표의 차례


class FormDraft(BaseModel):
    tables: list[DTable]
    edits: list[FormEdit]
    skipped: int = 0  # 옮기지 않은 표(명단·결산처럼 양식 밖 표, 두 번째 전체 표 등) — 화면이 알린다 (리뷰 M6)
    truncated: bool = False  # 표가 많아 앞부분만 읽었다


def _cell_text(text: str) -> str:
    """칸 글: 줄마다 공백을 모으고 빈 줄은 뺀다 (칸 안 문단 줄바꿈은 남긴다)"""
    return "\n".join(line for line in (clean(x) for x in str(text)[:DRAFT_CELL].split("\n")) if line)


def rebuild(cells: list[list]) -> DTable | None:
    """칸 목록([열, 행, 가로 병합, 세로 병합, 글]) → 행마다 칸. 세로 병합 칸은 맨 위 행에만 두고 rows로 높이를 적는다."""
    if not cells:
        return None
    norm = []
    for col, row, colspan, rowspan, text in cells:
        col, row = int(col), int(row)
        if col < 0 or row < 0 or row >= MAX_ROWS or col >= MAX_COLS:
            continue
        norm.append((col, row, min(max(int(colspan), 1), MAX_SPAN), min(max(int(rowspan), 1), MAX_SPAN), _cell_text(text)))
    if not norm:
        return None
    cols = min(MAX_COLS, max(c + s for c, _, s, _, _ in norm))
    height = min(MAX_ROWS, max(r + h for _, r, _, h, _ in norm))
    owner: list[list[tuple[int, int] | None]] = [[None] * cols for _ in range(height)]  # 칸 위치 → 덮는 칸의 (행, 열)
    starts: dict[tuple[int, int], DCell] = {}
    for col, row, span, tall, text in sorted(norm, key=lambda x: (x[1], x[0])):
        span, tall = min(span, cols - col), min(tall, height - row)
        if owner[row][col] is not None:
            continue  # 앞 칸의 병합에 덮인 칸 (깨진 표)
        # 이미 다른 칸이 차지한 곳까지는 넓히지 않는다
        span = next((i for i in range(1, span) if owner[row][col + i] is not None), span)
        tall = next((i for i in range(1, tall) if any(owner[row + i][col + j] is not None for j in range(span))), tall)
        starts[(row, col)] = DCell(col=col, span=span, rows=tall, text=text)
        for r in range(row, row + tall):
            for c in range(col, col + span):
                owner[r][c] = (row, col)
    out: list[list[DCell]] = []
    for r in range(height):
        line, c = [], 0
        while c < cols:
            own = owner[r][c]
            if own is None:
                line.append(DCell(col=c))
                c += 1
            elif own == (r, c):
                line.append(starts[own])
                c += starts[own].span
            else:  # 위 행에서 내려온 세로 병합 — 이 행에는 칸을 두지 않는다
                c += starts[own].span if own[1] == c else 1
        out.append(line)
    return DTable(kind="", cols=cols, rows=out)


def _find(t: DTable, row: int, col: int) -> tuple[int, DCell] | None:
    """(행, 열)을 덮는 칸과 그 칸의 맨 위 행 — 읽기 격자는 세로 병합 글을 아래 행에도 둔다"""
    for r in range(min(row, len(t.rows) - 1), max(-1, row - MAX_SPAN), -1):
        hit = next((c for c in t.rows[r] if c.col == col), None)
        if hit is not None:
            return (r, hit) if r + hit.rows > row else None
    return None


def _text_at(t: DTable, row: int, col: int) -> str | None:
    hit = _find(t, row, col) if row >= 0 else None
    return hit[1].text if hit else None


def _slot(t: DTable, row: int, col: int) -> tuple[int, int] | None:
    """칸 이름(시기·기획의도…)의 값 칸. 라벨이 두 열을 덮어 읽기 격자의 열이 라벨에 가려졌으면 라벨 다음 칸으로 (리뷰 L4)"""
    hit = _find(t, row, col)
    if hit:
        return hit[0], col
    if not 0 <= row < len(t.rows):
        return None
    cells = sorted(t.rows[row], key=lambda c: c.col)
    nxt = next((c for c in cells if c.col > 0 and c.col <= col + 1 and c.col + c.span > col), None) or (cells[1] if len(cells) > 1 else None)
    return (row, nxt.col) if nxt else None


_YEAR_HEAD = re.compile(r"^(?:20\d{2}|\d{2}\s*년|\d{2}(?=\s*[.\-/]\s*\d{1,2}\s*[.\-/]\s*\d{1,2}))\s*[.\-/년]?\s*")  # '26.10.01'의 26도 연도
_MONTH_OF = re.compile(r"^(\d{1,2})\s*(?:[.\-/월~∼]|$)")
_MONTH_IN = re.compile(r"\d{4}년 ?(\d{1,2})월")
_MONTH_RANGE = re.compile(r"^\d{1,2}\s?[-~∼]\s?\d{1,2}\s?월")
_HAS_MONTH = re.compile(r"월|\d\s?[./-]\s?\d")
_SCORE = re.compile(r"^(\d)\s*(?:/\s*5|점|개)?$")


def month_of(period: str) -> str:
    """'10.1~10.3'·'2026.10.01'·'10/15'·'10월 1일'·'2026년 10월'·'~2026.10.31' → '10월'. 모르면 빈 글"""
    if "분기" in period:  # '3/4분기'는 달이 아니다 (리뷰 L2)
        return ""
    text = _YEAR_HEAD.sub("", clean(period).lstrip("~∼ "), count=1)
    m = _MONTH_OF.match(text)
    if not m or not 1 <= int(m[1]) <= 12:
        return ""
    return f"{int(m[1])}월"


def _spans_months(period: str, month: str) -> bool:
    """'9~10월'·'10월 1일 ~ 11월 3일'처럼 기간 끝이 다른 달이면 한 달로 줄이지 않고 사람이 고르게 (리뷰 L2)"""
    text = clean(period).lstrip("~∼ ")
    if _MONTH_RANGE.match(text):  # '9-10월'·'3~4월'
        return True
    parts = re.split(r"\s*[~∼]\s*", text)
    # 끝 쪽은 달이 분명할 때만 ('10.1~3'의 3은 날이다) (리뷰 N2)
    return len(parts) > 1 and any(_HAS_MONTH.search(p) and month_of(p) not in ("", month) for p in parts[1:])


def stars_of(rating: str) -> str:
    """'4/5'·'4점'·'★★★★'(빈 별 없음) → '★★★★☆'. 별을 하나도 채우지 않았거나 모르면 빈 글(평가는 사람이 정한다)"""
    text = clean(rating).replace("️", "").replace("⭐", "★")
    filled, empty, other = _stars(text)
    if other:
        m = _SCORE.match(text)
        n = int(m[1]) if m else -1
    elif filled + empty != 5 and filled <= 5:
        n = filled
    else:
        return ""
    return "★" * n + "☆" * (5 - n) if 1 <= n <= 5 else ""


def _needs(fields: dict[str, str], slots: dict) -> list[str]:
    """초안을 권할 칸: 비었거나, 사업내용이 짧은 칸 (점검의 detail-empty·detail-short와 같은 기준)"""
    out = []
    for f in DETAIL_FIELDS:
        text = clean(fields.get(f, ""))
        if f in slots and (not text or (f == "사업내용" and len(text) < SHORT_CONTENT)):
            out.append(f)
    return out


def _ratio(a: str, b: str) -> float:
    return difflib.SequenceMatcher(None, squash(a), squash(b)).ratio()


def _close(name: str, names: list[str]) -> str | None:
    if len(name) > MAX_MATCH_NAME:
        return None
    hit = difflib.get_close_matches(name, [n for n in names if len(n) <= MAX_MATCH_NAME], n=1, cutoff=0.4)
    return hit[0] if hit else None


def _short(text: str, n: int = 40) -> str:
    text = " ".join(text.split())
    return text if len(text) <= n else text[: n - 1] + "…"


def _norm_no(n: str) -> str:
    n = clean(n)
    return str(int(n)) if n.isdigit() else n


class _TooBig(Exception):
    pass


def _size(cells: list[list]) -> int:
    """다시 지을 표의 칸 수 어림 (열 × 행, 상한 안에서)"""
    try:
        cols = min(MAX_COLS, max((int(c) + max(int(s), 1) for c, r, s, h, _ in cells if 0 <= int(r) < MAX_ROWS), default=0))
        rows = min(MAX_ROWS, max((int(r) + max(int(h), 1) for c, r, s, h, _ in cells if 0 <= int(c) < MAX_COLS), default=0))
    except (TypeError, ValueError):
        return MAX_CELLS + 1
    return cols * rows


def form_draft(blocks: list[dict], form: AuditForm, truncated: bool = False) -> FormDraft | None:
    """truncated: 파일을 읽을 때(추출 단계) 이미 잘렸는지 — 화면이 알린다 (리뷰 N1)"""
    try:
        return _form_draft(blocks, form, truncated)
    except _TooBig:
        return None


def _form_draft(blocks: list[dict], form: AuditForm, truncated: bool) -> FormDraft | None:
    tables: list[DTable] = []
    heads: list[str] = []  # 블록마다 그때까지의 장 제목 (문단 제목만 — 표 안 제목은 기본 이름으로)
    current = ""
    for block in blocks:
        text = clean(block.get("p", ""))
        if text and _HEADING.match(text) and len(_ROMAN_ANY.findall(" " + text)) < 2:
            current = text
        heads.append(current)
    taken: set[int] = set()
    budget = [MAX_CELLS]

    def take(block: int, kind: str, **extra) -> int | None:
        if not 0 <= block < len(blocks) or "t" not in blocks[block]:
            return None
        taken.add(block)
        raw = blocks[block]["t"]
        budget[0] -= _size(raw)  # 짓기 전에 크기를 어림해 넘으면 바로 멈춘다 (리뷰 N3)
        if budget[0] < 0:
            raise _TooBig
        t = rebuild(raw)
        if t is None:
            return None
        tables.append(t.model_copy(update={"kind": kind, "section": heads[block], **extra}))
        return len(tables) - 1

    ov = take(form.overview_block, "overview") if form.overview_block >= 0 else None
    detail_tables = [take(d.block, "detail", name=d.name) for d in form.details]
    for d, t in zip(form.details, detail_tables):
        if t is None:
            continue
        fields = dict(d.fields)
        for f, (r, c) in [*d.field_at.items(), *([("시기", d.period_at)] if d.period_at else [])]:
            spot = _slot(tables[t], r, c)
            if not spot:
                continue
            # '사업내용 | (빈칸) | 담당 | 총무부' — 읽기는 옆 라벨을 값으로 봤다. 빈 값 칸을 채울 곳으로 (리뷰 N4)
            cells = {x.col: x for x in tables[t].rows[spot[0]]}
            label = cells.get(0)
            nxt = cells.get(label.span) if label else None
            if nxt is not None and not nxt.text and spot[1] > nxt.col:
                spot = (spot[0], nxt.col)
                if f in fields:
                    fields[f] = ""
            tables[t].slots[f] = spot
        tables[t].needs = _needs(fields, tables[t].slots)
    book_tables = []
    raw_seen: set[str] = set()
    for b in form.receipts:
        no = str(b.number) if b.number is not None else ""
        # 번호 없는 제목: 짧은 것만, 안내문(※·괄호)이 아니고, 앞 영수증철이 이미 쓴 제목은 되풀이하지 않는다 (리뷰 N5)
        raw = b.title_raw if len(b.title_raw) <= 40 and not re.match(r"^[※*(（\[]", b.title_raw) and b.title_raw not in raw_seen else ""
        raw_seen.add(b.title_raw)
        title = f"{b.number}. {b.name}" if b.number is not None else (b.name or raw)
        i = take(b.block, "receipt", title=title, title_no=no, title_name=b.name)
        if i is not None and b.titled:  # 표 첫 줄에 넣은 제목은 표 위 제목으로 옮긴다
            tables[i].rows = tables[i].rows[b.head:]
        book_tables.append(i)
    for p in form.pledges:
        take(p.block, "pledge", name=p.name)
    if not tables:
        return None
    # 옮기지 않는 표: 칸이 넷 이상인 표만 센다 (제목만 든 작은 표는 표 위 제목으로 쓰였다)
    skipped = sum(
        1 for i, b in enumerate(blocks)
        if "t" in b and i not in taken and sum(1 for c in b["t"] if clean(str(c[4]))) > 3
    )

    edits: list[FormEdit] = []
    ids: set[str] = set()

    def cell(code: str, t: int | None, row: int, col: int, after: str, title: str, detail: str = "", on: bool = True) -> None:
        hit = _find(tables[t], row, col) if t is not None and row >= 0 and col >= 0 else None
        if hit is None or hit[1].text == after:
            return
        row, before = hit[0], hit[1].text
        eid = f"{code}:{t}:{row}:{col}"
        if eid in ids:  # 세로로 합친 칸을 여러 줄이 함께 쓴다 — 한 번만 (리뷰 L1)
            return
        ids.add(eid)
        edits.append(FormEdit(id=eid, code=code, title=title, detail=detail, on=on,
                              changes=[Change(table=t, row=row, col=col, before=before, after=after)]))

    # 전체 사업계획서: 시기 → 'N월', 평가 → 별 5칸
    cols = form.overview_cols
    detail_by = {squash(d.name): d for d in form.details if d.name}
    for r in form.overview:
        label = r.name or f"{r.no}번째 줄"
        p = clean(r.period)
        if "period" in cols and not _MONTH.fullmatch(p):
            month = month_of(p)
            if not month and not p and squash(r.name) in detail_by:  # 비었으면 세부 표의 날짜에서
                m = _MONTH_IN.search(detail_by[squash(r.name)].period) or _MONTH_OF.match(clean(detail_by[squash(r.name)].period))
                month = f"{int(m[1])}월" if m and 1 <= int(m[1]) <= 12 else ""
            if month:
                ranged = bool(p) and _spans_months(p, month)
                cell("form-overview-month", ov, r.at, cols["period"], month, f"‘{label}’ 시기 ‘{_short(p) or '(빈칸)'}’ → ‘{month}’",
                     "전체 사업계획서의 시기는 월로 적어요." + ("" if p else " 세부 표의 날짜에서 가져왔어요.")
                     + (" 두 달에 걸친 사업이라 확인하고 골라요." if ranged else ""), on=not ranged)
        if "rating" in cols and clean(r.rating):
            stars = stars_of(r.rating)
            if stars:
                cell("form-rating", ov, r.at, cols["rating"], stars, f"‘{label}’ 평가 ‘{clean(r.rating)}’ → ‘{stars}’",
                     "평가는 별 5개 기준으로 적어요.")

    # 세부 사업계획서: 시기 꼴, 사업명
    names = [r.name for r in form.overview if r.name]
    keys = {squash(n) for n in names}
    rank: dict[str, int] = {}
    for i, n in enumerate(names):
        rank.setdefault(squash(n), i)
    for t in detail_tables:
        if t is not None:
            tables[t].rank = rank.get(squash(tables[t].name))
    for d, t in zip(form.details, detail_tables):
        label = d.name or "(사업명 없음)"
        p = _DASHES.sub("~", clean(d.period))
        if d.period_at and p and t is not None and "시기" in tables[t].slots:
            head = _PERIOD_OK.match(p)
            after, on, why = "", True, ""
            if head and _period_ok(head[0]) and p[head.end():].strip():
                # 날짜 뒤 시각·장소는 지운다 — 내용이 빠지므로 사람이 보고 고른다 (리뷰 M2)
                after, on, why = head[0], False, f" 뒤의 ‘{_short(p[head.end():].strip(), 30)}’는 빠지니 사업내용에 옮겨 적어요."
            elif not _period_ok(p):
                after = _example(p, form.year)
            if after:
                sr, sc = tables[t].slots["시기"]
                cell("form-detail-period", t, sr, sc, after, f"‘{label}’ 시기 ‘{_short(p)}’ → ‘{after}’",
                     "세부 사업계획서의 시기는 ‘2026년 6월 29일’ 꼴로 적어요." + why, on=on)
        if d.name and d.name_at and keys and squash(d.name) not in keys:
            close = _close(d.name, names)
            if close:
                before = _text_at(tables[t], *d.name_at) if t is not None else None
                if before and d.name in before:
                    sure = _ratio(d.name, close) >= SURE
                    cell("form-detail-unknown", t, *d.name_at, before.replace(d.name, close, 1),
                         f"세부 사업명 ‘{d.name}’ → ‘{close}’", "전체 사업계획서의 사업명과 똑같이 맞춰요."
                         + ("" if sure else " 이름이 많이 달라 같은 사업일 때만 고르세요."), on=sure)
                    if edits and edits[-1].code == "form-detail-unknown" and edits[-1].changes[0].table == t:
                        edits[-1].rank = rank.get(squash(close))

    # 세부 표가 없는 사업 → 빈 세부 표 (사업명·시기만 채움)
    have = {squash(tables[t].name) for t in detail_tables if t is not None and tables[t].name}
    near = {squash(_close(d.name, names) or "") for d in form.details if d.name and squash(d.name) not in keys}
    if form.details:
        for r in form.overview:
            k = squash(r.name)
            if not r.name or k in have or k in near:
                continue
            rows = [[DCell(col=0, text="사업명"), DCell(col=1, text=r.name)], [DCell(col=0, text="시기"), DCell(col=1)]]
            rows += [[DCell(col=0, text=f), DCell(col=1)] for f in DETAIL_FIELDS]
            eid = f"form-detail-missing:{len(tables)}"
            slots = {"시기": (1, 1), **{f: (i + 2, 1) for i, f in enumerate(DETAIL_FIELDS)}}
            section = next((tables[t].section for t in detail_tables if t is not None), tables[ov].section if ov is not None else "")
            tables.append(DTable(kind="detail", cols=2, rows=rows, name=r.name, optional=eid, section=section,
                                 slots=slots, needs=list(DETAIL_FIELDS), rank=rank.get(k)))
            detail_tables.append(len(tables) - 1)
            have.add(k)
            edits.append(FormEdit(id=eid, code="form-detail-missing", title=f"‘{r.name}’ 세부 사업계획서 빈 표 추가",
                                  detail="사업명만 채운 빈 표를 넣어요. 시기·기획의도·사업내용·사업평가·개선방향을 채워 주세요."))

    # 세부 표 순서 → 전체 표 순서 (이름이 맞는 표만 앞으로, 나머지는 원래 순서로 뒤에) — 기본 선택 기준
    renamed = {e.changes[0].table: e.rank for e in edits if e.code == "form-detail-unknown" and e.on}
    present = [t for t in detail_tables if t is not None]

    def place(t: int) -> int:
        r = renamed.get(t, tables[t].rank)
        return len(names) if r is None else r

    ordered = sorted(present, key=lambda t: (place(t), present.index(t)))
    if names and ordered != present:
        edits.append(FormEdit(id="form-detail-order", code="form-detail-order", title="세부 사업계획서를 전체 표 순서로",
                              detail="세부 표를 전체 사업계획서와 같은 일정 순으로 옮겨요.", order=ordered))

    # 영수증철: 사업명, 사업번호(제목의 번호와 이름을 따로 고친다), 분류번호 차례
    key_no: dict[str, int] = {}
    for i, n in enumerate(names, 1):
        key_no.setdefault(squash(n), i)
    for b, t in zip(form.receipts, book_tables):
        if t is None:
            continue
        name, number = b.name, b.number
        if b.name and keys and squash(b.name) not in keys:
            close = _close(b.name, names)
            if close:
                sure = _ratio(b.name, close) >= SURE
                edits.append(FormEdit(id=f"receipt-name:{t}", code="receipt-name", title=f"영수증철 ‘{b.name}’ → ‘{close}’", on=sure,
                                      detail="영수증철의 사업명도 전체 사업계획서와 똑같이 맞춰요."
                                      + ("" if sure else " 이름이 많이 달라 같은 사업일 때만 고르세요."),
                                      changes=[Change(table=t, row=-1, col=1, before=b.name, after=close)]))
                name = close
        want = key_no.get(squash(name))
        if number is not None and want and want != number:
            edits.append(FormEdit(id=f"receipt-number:{t}", code="receipt-number", on=False,
                                  title=f"영수증철 ‘{name}’ 사업번호 {number} → {want}",
                                  detail="영수증 폴더 이름·파일 이름(‘사업번호-분류번호’)도 함께 바꿔야 해서 기본으로 고르지 않아요.",
                                  changes=[Change(table=t, row=-1, col=0, before=str(number), after=str(want))]))
        seq = _receipt_seq(tables[t], b, t)
        if seq:
            nos, changes, stuck = seq
            edits.append(FormEdit(id=f"receipt-seq:{t}", code="receipt-seq", on=not stuck,
                                  title=f"영수증철 {name or ''} 분류번호를 1부터 차례로".replace("  ", " "),
                                  detail=f"지금 번호: {', '.join(n or '(빈칸)' for n in nos[:12])}. 영수증 파일 이름(‘사업번호-분류번호’)도 같은 번호로 맞춰요."
                                  + (" 합친 칸이나 번호만 적힌 빈 줄이 있어 확인하고 골라요." if stuck else ""),
                                  changes=changes))
    return FormDraft(tables=tables, edits=edits[:MAX_EDITS], skipped=skipped, truncated=form.truncated or truncated)


def _receipt_seq(t: DTable, b, ti: int) -> tuple[list[str], list[Change], bool] | None:
    """영수증철 분류번호를 1부터 차례로 — 번호 칸 하나를 여러 줄이 함께 쓰면(세로 병합) 한 건으로 센다 (리뷰 M4).
    바꿀 수 없는 칸(합친 칸·글이 다른 칸)이 있거나, 번호만 적힌 빈 줄과 겹치는 번호가 생기면 stuck — 기본으로 고르지 않는다."""
    shift = b.head if b.titled else 0
    entries: list[tuple[int | None, tuple[int, DCell] | None, str]] = []
    for r in (r for r in b.rows if r.source or r.amount_text):
        hit = _find(t, r.at - shift, b.no_col)
        if hit is not None and entries and entries[-1][0] == hit[0]:
            continue  # 위 줄과 같은 번호 칸
        entries.append((hit[0] if hit else None, hit, r.no))
    nos = [no for _, _, no in entries]
    if not entries or [_norm_no(n) for n in nos] == [str(i) for i in range(1, len(entries) + 1)]:
        return None
    changes, stuck = [], False
    for i, (_, hit, no) in enumerate(entries, 1):
        if _norm_no(no) == str(i):
            continue
        if hit is None or hit[1].text != no:
            stuck = True
            continue
        changes.append(Change(table=ti, row=hit[0], col=b.no_col, before=no, after=str(i)))
    used = {r for r, _, _ in entries if r is not None}
    head_row = b.head - shift
    others = {
        _norm_no(c.text)
        for r in range(head_row + 1, len(t.rows)) if r not in used
        for c in t.rows[r] if c.col == b.no_col and clean(c.text).isdigit()
    }
    if others & {str(i) for i in range(1, len(entries) + 1)}:
        stuck = True
    return (nos, changes, stuck) if changes else None
