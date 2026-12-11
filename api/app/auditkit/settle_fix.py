"""정산서 점검 결과 중 답이 정해진 것만 '어느 칸을 무엇으로' 고칠지 만든다 — 엑셀은 브라우저가 원본 사본에 고친다.

서버는 정산서 파일을 다시 받지 않는다. 화면은 칸의 지금 값이 `old`와 같을 때만 바꾼다(다른 파일·고친 뒤 다시 고치기 방지).
- 차액: 지출 줄만 '예산안 − 지출금' 함수로 되돌린다 (양식의 함수를 지운 경우). 금액을 글자로 적은 줄은 함수를 만들지 않는다
- 계: 바로 앞 끊는 줄(머리줄·계·소계) 다음부터 이 계 줄 앞까지를 더하는 함수로 되돌린다.
  그 범위의 줄이 점검이 더한 줄과 똑같고, 같은 (구역, 구분)의 계가 하나일 때만 — 맞는 계·맨 아래 합계를 덮어쓰지 않게 (리뷰 12-11)
- 영수증번호가 날짜로 바뀐 것: '2-1' 글자로 (엑셀이 2월 1일로 바꾼 것). 연도가 거래 연도와 멀면
  '2-29'·'1-32'가 2029년 2월·1932년 1월로 바뀐 것이라 '월-연도 끝 두 자리'를 기본 해제로 제안한다
- 사업 지출금 ≠ 사업별 회계 출금 합: 어느 쪽이 맞는지 몰라 기본으로 고르지 않는다 (예산안 줄이 하나일 때만 제안)
"""

from collections import Counter, defaultdict
from datetime import date

from pydantic import BaseModel

from app.auditkit.grid import squash
from app.auditkit.settle import _EXCEL_DATE, Settlement, _at
from app.review.numbers import won

MAX_FIXES = 300
NAME = 40  # 제목에 넣는 사업명 길이 상한 (응답 크기)


class CellFix(BaseModel):
    code: str  # 어느 점검 결과를 고치는지 (settle-diff 등)
    sheet: str
    row: int
    col: int
    cell: str  # 'G5'
    old: int | str | None  # 지금 칸 값 — 다르면 화면이 고치지 않는다
    value: int | str  # 새 값 (함수면 계산 결과)
    formula: str = ""  # '=' 없이 ('C5-E5')
    text: bool = False  # 글자 칸으로 (영수증번호)
    title: str
    detail: str = ""
    on: bool = True  # 기본으로 고를지


def column(n: int) -> str:
    """1 → A, 27 → AA"""
    out = ""
    while n > 0:
        n, r = divmod(n - 1, 26)
        out = chr(65 + r) + out
    return out


def _short(name: str) -> str:
    return name if len(name) <= NAME else name[: NAME - 1] + "…"


def _receipt(text: str, ref_year: int) -> tuple[str, bool, str]:
    """엑셀이 날짜로 바꾼 영수증번호 → (되돌릴 글, 기본 선택, 설명)"""
    y, mo, d = int(text[:4]), int(text[5:7]), int(text[8:10])
    if abs(y - ref_year) <= 1:
        if d == 1 and y % 100 >= 29:  # 2029년의 '2-29'도 2029-02-01이 된다 — '2-1'인지 '2-29'인지 모른다
            return (f"{mo}-{d}", False,
                    f"‘{mo}-{d}’ 또는 ‘{mo}-{y % 100}’일 수 있어요. 실제 영수증 번호가 ‘{mo}-{d}’일 때만 고르세요.")
        return f"{mo}-{d}", True, "엑셀이 날짜로 바꾼 것을 글자 칸으로 되돌려요. 실제 영수증 번호와 같은지 확인해요."
    if d == 1:
        return (f"{mo}-{y % 100}", False,
                f"엑셀이 ‘{mo}-{y % 100}’을 {y}년 {mo}월로 바꾼 것 같아요. 실제 영수증 번호가 맞을 때만 고르세요.")
    return "", False, ""


def settle_fixes(s: Settlement) -> list[CellFix]:
    out: list[CellFix] = []

    for b in s.budget:
        if b.budget is None or b.expense is None or b.diff is None or b.diff == b.budget - b.expense:
            continue
        if b.kind != "지출" or not b.plain or not (b.src and b.c_budget and b.c_expense and b.c_diff):
            continue  # 수입 줄의 차액은 '예산 − 수입'일 수 있다 (리뷰 12-11)
        f = f"{column(b.c_budget)}{b.row}-{column(b.c_expense)}{b.row}"
        name = _short(b.business or b.item)
        out.append(CellFix(code="settle-diff", sheet=b.src, row=b.row, col=b.c_diff, cell=f"{column(b.c_diff)}{b.row}",
                           old=b.diff, value=b.budget - b.expense, formula=f,
                           title=f"‘{name}’ 차액 {won(b.diff)} → {won(b.budget - b.expense)}",
                           detail=f"{column(b.c_diff)}{b.row} 칸을 ‘={f}’ 함수로 되돌려요."))

    seg: dict[tuple[str, str], list] = defaultdict(list)
    for b in s.budget:
        seg[(b.fund, b.kind)].append(b)
    count = Counter((t.fund, t.kind) for t in s.totals)
    for t in s.totals:
        rows = seg.get((t.fund, t.kind))
        if t.value is None or t.kind not in ("수입", "지출") or not rows or not (t.src and t.col) or s.truncated:
            continue
        if count[(t.fund, t.kind)] != 1:
            continue  # 같은 구역에 계가 여럿(예비비 계·맨 아래 합계) — 어느 줄까지 더할지 모른다
        got = sum(((b.income if t.kind == "수입" else b.expense) or 0) for b in rows)
        if got == t.value:
            continue
        cols = {b.c_income if t.kind == "수입" else b.c_expense for b in rows}
        if any(b.src != t.src or not b.plain for b in rows) or len(cols) != 1 or 0 in cols:
            continue  # 구역이 여러 시트에 나뉘었거나, 열이 다르거나, 금액을 글자로 적었으면 함수를 만들지 않는다
        start = max((r for src, r in s.breaks if src == t.src and r < t.row), default=0)
        between = {b.row for b in s.budget if b.src == t.src and start < b.row < t.row}
        if between != {b.row for b in rows}:
            continue  # 끊는 줄 사이의 줄이 점검이 더한 줄과 다르다
        first = min(between)
        a = column(cols.pop())
        f = f"SUM({a}{first}:{a}{t.row - 1})" if first < t.row - 1 else f"SUM({a}{first})"
        label = f"{t.fund} {t.kind} 계".strip()
        out.append(CellFix(code="settle-total", sheet=t.src, row=t.row, col=t.col, cell=f"{column(t.col)}{t.row}",
                           old=t.value, value=got, formula=f, title=f"{label} {won(t.value)} → {won(got)}",
                           on=t.label != "합계",  # '합계' 줄은 전체 합·잔액일 수 있다 — 확인하고 고르게
                           detail=f"{column(t.col)}{t.row} 칸을 ‘={f}’ 함수로 되돌려요."
                           + (" ‘합계’ 줄이라 전체 합계나 잔액 칸이면 고르지 마세요." if t.label == "합계" else "")))

    this_year = date.today().year
    for t in s.txns:
        if not (_EXCEL_DATE.fullmatch(t.receipts_text) and t.src and t.c_rec):
            continue
        value, on, detail = _receipt(t.receipts_text, int(t.date[:4]) if t.date else this_year)
        if not value:
            continue
        out.append(CellFix(code="settle-txn-receipt", sheet=t.src, row=t.row, col=t.c_rec, cell=f"{column(t.c_rec)}{t.row}",
                           old=t.receipts_text[:10], value=value, text=True, on=on,
                           title=f"{_short(_at(t))} 영수증번호 {t.receipts_text[:10]} → {value}", detail=detail))

    if s.has_budget and s.has_txns and not s.truncated and any(t.kind == "출금" for t in s.txns):
        spent: dict[str, int] = defaultdict(int)
        for t in s.txns:
            if t.kind == "출금" and t.amount and t.business:
                spent[squash(t.business)] += t.amount
        rows_by: dict[str, list] = defaultdict(list)
        for b in s.budget:
            if b.kind == "지출" and b.business:
                rows_by[squash(b.business)].append(b)
        for k, rows in rows_by.items():
            plan = sum(b.expense or 0 for b in rows)
            got = spent.get(k, 0)
            if not plan or got == plan or len(rows) != 1 or not got:
                continue  # 항목이 여러 줄이면 어느 줄을 바꿀지 모른다
            b = rows[0]
            if not (b.src and b.c_expense and b.plain):
                continue
            out.append(CellFix(code="settle-business-sum", sheet=b.src, row=b.row, col=b.c_expense,
                               cell=f"{column(b.c_expense)}{b.row}", old=b.expense, value=got,
                               title=f"‘{_short(b.business)}’ 지출금 {won(b.expense)} → {won(got)} (사업별 회계 출금 합계)",
                               detail="사업별 회계가 맞을 때만 고르세요. 영수증이 빠진 거래가 있으면 사업별 회계를 먼저 채워요.",
                               on=False))
    return out[:MAX_FIXES]
