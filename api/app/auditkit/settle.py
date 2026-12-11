"""정산서 엑셀(감사 양식: '예산안 수입지출' + '사업별 회계') → 구조 + 점검.

열은 머리줄 글자로 찾는다(시트 이름·열 위치는 단위마다 다를 수 있다). 거래자 칸(개인 이름)은 읽지 않는다.
"""

import math
import re
from collections import defaultdict
from datetime import date

from pydantic import BaseModel, Field

from app.auditkit.form import SOURCES
from app.auditkit.grid import amount, clean, josa, squash
from app.review.models import Finding
from app.review.numbers import won

BASIS = "정기감사 메뉴얼 3)·6)"
# 앞뒤에 숫자·하이픈이 붙지 않은 것만 — 엑셀이 '2-1'을 날짜(2026-02-01)로 바꾼 값에서 '026-02'를 뽑지 않게 (리뷰 M6)
_RECEIPT_NO = re.compile(r"(?<![\d-])(\d{1,3})\s?-\s?(\d{1,3})(?![\d-])")
_RECEIPT_RANGE = re.compile(r"(?<![\d-])(\d{1,3})\s?-\s?(\d{1,3})\s?[~∼]\s?(?:(\d{1,3})\s?-\s?)?(\d{1,3})(?![\d-])")
_EXCEL_DATE = re.compile(r"\d{4}-\d{2}-\d{2}(?:[T ][\d:]+)?")
TOTAL_WORDS = {"계", "합계", "소계", "총계", "총합계", "잔액", "누계"}
MAX_TXNS = 5000
MAX_BUDGET = 2000
_TEMPLATE_TITLE = re.compile(r"OOOO|○○○○|0000|\(기구명\)")
_DASH_LIKE = re.compile(r"[‐-―−_]")  # '1–1'(긴 줄표)·'1_1'도 영수증번호로 (파일럿 12-03)
SAME_AS_ABOVE = {"〃", '"', "״", "상동", "동일", "위와같음"}
TXN_KIND = {"입금": "입금", "수입": "입금", "출금": "출금", "지출": "출금"}  # 구분을 '수입/지출'로 적어도 (파일럿)
_YEAR_IN = re.compile(r"(20\d{2})\s?년")
_DATE8 = re.compile(r"(20\d{2})(\d{2})(\d{2})(?:\.0)?")  # 날짜 칸에 '20260305'로 적은 것


class BudgetRow(BaseModel):
    fund: str = ""
    kind: str = ""  # 수입 | 지출
    business: str = ""
    item: str = ""
    budget: int | None = None
    income: int | None = None
    expense: int | None = None
    diff: int | None = None
    row: int = 0
    # 칸 위치(시트 이름·열 번호, 1부터, 0 = 없음) — 고친 엑셀 만들기(settle_fix)만 쓰고 응답에는 싣지 않는다
    src: str = Field(default="", exclude=True)
    c_budget: int = Field(default=0, exclude=True)
    c_income: int = Field(default=0, exclude=True)
    c_expense: int = Field(default=0, exclude=True)
    c_diff: int = Field(default=0, exclude=True)
    plain: bool = Field(default=True, exclude=True)  # 예산·수입·지출 칸이 숫자(또는 빈 칸)다 — 글자 금액이면 함수를 만들지 않는다


class Total(BaseModel):
    fund: str = ""
    kind: str = ""
    value: int | None = None
    row: int = 0
    src: str = Field(default="", exclude=True)
    col: int = Field(default=0, exclude=True)
    label: str = Field(default="", exclude=True)  # '계' | '합계' — 합계는 전체 합·잔액일 수 있다


class Txn(BaseModel):
    fund: str = ""
    kind: str = ""  # 입금 | 출금
    date: str = ""  # YYYY-MM-DD, 못 읽으면 빈 글
    date_text: str = ""
    business: str = ""
    item: str = ""
    amount: int | None = None
    receipts: list[str] = Field(default_factory=list, max_length=100)
    receipts_text: str = ""
    row: int = 0
    sheet: str = Field(default="", max_length=60)  # 거래 시트가 둘 이상일 때만 (자치비·기금 시트를 나눈 경우)
    src: str = Field(default="", exclude=True)
    c_rec: int = Field(default=0, exclude=True)


class Settlement(BaseModel):
    # 예산 시트에서 구역을 끊는 줄(머리줄·계·소계·총계·구역 머리) — (시트, 행). 고친 엑셀 만들기만 쓴다
    breaks: list[tuple[str, int]] = Field(default_factory=list, exclude=True)
    title: str = ""
    budget: list[BudgetRow] = Field(default_factory=list, max_length=2000)
    totals: list[Total] = Field(default_factory=list, max_length=500)
    txns: list[Txn] = Field(default_factory=list, max_length=5000)
    has_budget: bool = False
    has_txns: bool = False
    truncated: bool = False


def _sheet(cells: list[list]) -> dict[int, dict[int, object]]:
    rows: dict[int, dict[int, object]] = defaultdict(dict)
    for r, c, v in cells:
        rows[int(r)][int(c)] = v
    return rows


def _num(v) -> int | None:
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return int(round(v)) if math.isfinite(v) else None  # 1E999 → inf (리뷰 L3)
    return amount(str(v)) if v not in (None, "") else None


def _plain(v) -> bool:
    """숫자 칸이거나 빈 칸 — '50,000원' 같은 글자 금액은 엑셀 함수가 더하지 못한다"""
    return v is None or v == "" or (isinstance(v, (int, float)) and not isinstance(v, bool))


def _text(v) -> str:
    return clean(str(v)) if v is not None else ""


def _find_header(rows: dict[int, dict[int, object]], *need: str) -> tuple[int, dict[str, int]] | None:
    for r in sorted(rows)[:30]:
        heads = {c: squash(str(v)) for c, v in rows[r].items()}
        if all(any(n in h for h in heads.values()) for n in need):
            return r, {h: c for c, h in heads.items()}
    return None


def _col(heads: dict[str, int], *words: str, exact: bool = False) -> int | None:
    for w in words:
        for h, c in heads.items():
            if (h == w) if exact else (w in h):
                return c
    return None


def parse_settlement(grid: dict) -> Settlement:
    out = Settlement(truncated=bool(grid.get("truncated")))
    txn_sheets = 0
    for sheet in grid.get("sheets", []):
        rows = _sheet(sheet.get("cells", []))
        if not rows:
            continue
        budget = _find_header(rows, "사업명", "예산")
        txns = _find_header(rows, "사업명", "금액", "영수증")
        if budget and not txns:
            # 예산 시트를 자치비·기금으로 나눠 쓰면 모두 읽는다 — 둘째를 버리면 그 사업이 전부 '예산안에 없어요'가 됐다 (리뷰 12-03)
            if not out.has_budget:
                first = rows[min(rows)]
                out.title = _text(first.get(min(first))) if first else ""
            out.has_budget = True
            if len(out.budget) < MAX_BUDGET:
                _read_budget(rows, *budget, out, str(sheet.get("name", "")))
        elif txns and len(out.txns) < MAX_TXNS:  # 격자가 잘렸다는 표시(truncated)만으로 거래 시트를 버리지 않는다 (리뷰 12-03)
            # 사업별 회계를 자치비·기금 시트로 나눠 쓰면 모두 읽는다 — 둘째 시트를 버리면 사업마다 '지출금이 달라요'가 났다 (파일럿 12-03)
            out.has_txns = True
            txn_sheets += 1
            _read_txns(rows, *txns, out, clean(str(sheet.get("name", "")))[:60], str(sheet.get("name", "")))
    if txn_sheets < 2:
        for t in out.txns:
            t.sheet = ""
    return out


def _inherit(text: str, last: str) -> str:
    """사업명 칸을 세로 병합했거나 비웠거나 '〃'로 적으면 윗줄 사업명을 이어받는다 (파일럿 12-03)"""
    if squash(text) in SAME_AS_ABOVE:
        return last
    return text or last


def _read_budget(rows, head_row: int, heads: dict[str, int], out: Settlement, src: str = "") -> None:
    c_kind = _col(heads, "구분")
    c_biz, c_item = _col(heads, "사업명"), _col(heads, "항목")
    c_budget, c_in, c_out = _col(heads, "예산"), _col(heads, "수입"), _col(heads, "지출")
    c_diff, c_total = _col(heads, "차액"), _col(heads, "합계")
    fund, kind, last_biz = "", "", ""
    out.breaks.append((src, head_row))
    for r in sorted(rows):
        if r <= head_row:
            continue
        row = rows[r]
        get = lambda c: row.get(c) if c is not None else None  # noqa: E731
        label = squash(_text(get(c_kind)))
        if label in ("총계", "총합계", "소계", "계", "합계"):
            out.breaks.append((src, r))
        values = [get(c) for c in (c_biz, c_item, c_budget, c_in, c_out, c_total) if c is not None]
        if label in ("수입", "지출"):
            kind, last_biz = label, ""
        elif label in ("총계", "총합계"):
            continue  # 구역을 모두 더한 줄 — 마지막 구역의 계로 비교하면 틀린다 (리뷰 M5)
        elif label == "소계":
            last_biz = ""  # 소계는 구역 일부의 합 — 구역 전체 합과 비교하면 틀린다 (리뷰 12-03)
            continue
        elif label in ("계", "합계"):
            if len(out.totals) < 500:
                out.totals.append(Total(fund=fund, kind=kind, value=_num(get(c_total)), row=r, src=src, col=c_total or 0,
                                        label=label))
            last_biz = ""
            continue
        elif label and not any(v not in (None, "") for v in values):
            fund, kind, last_biz = _text(get(c_kind)), "", ""  # '자치비'·'과사지원금' 구역 머리줄
            out.breaks.append((src, r))
            continue
        biz, item = _text(get(c_biz)), _text(get(c_item))
        b, i, e = _num(get(c_budget)), _num(get(c_in)), _num(get(c_out))
        if not biz and not item and not i and not e and not b:
            continue  # 수식만 남은 빈 줄 (차액 0)
        biz = last_biz = _inherit(biz, last_biz)
        if len(out.budget) >= MAX_BUDGET:
            out.truncated = True
            break
        out.budget.append(BudgetRow(fund=fund, kind=kind, business=biz, item=item, budget=b, income=i, expense=e,
                                    diff=_num(get(c_diff)), row=r, src=src, c_budget=c_budget or 0,
                                    c_income=c_in or 0, c_expense=c_out or 0, c_diff=c_diff or 0,
                                    plain=all(_plain(get(c)) for c in (c_budget, c_in, c_out))))


def _date(y, m, d) -> tuple[str, str]:
    text = "-".join(_text(x) for x in (y, m, d))
    yy = int(_num(y) or 0)
    yy = yy + 2000 if 0 < yy < 100 else yy  # 연 칸에 '26'만 적으면 0026년이 아니라 2026년 (파일럿 12-03)
    try:
        return date(yy, int(_num(m) or 0), int(_num(d) or 0)).isoformat(), text
    except (TypeError, ValueError):
        return "", text


def receipt_ids(text: str) -> list[str]:
    """'1-1, 1-2' · '2-1~2-3'(범위는 펼침, 50장까지) · '01-02' → ['1-2']"""
    out: list[str] = []
    text = _DASH_LIKE.sub("-", text)
    for a, b, a2, b2 in _RECEIPT_RANGE.findall(text):
        if a2 and a2 != a:
            continue  # 사업이 다른 범위는 펼치지 않는다
        lo, hi = int(b), int(b2)
        out += [f"{int(a)}-{k}" for k in range(lo, min(hi, lo + 49) + 1)] if lo <= hi else []
    rest = _RECEIPT_RANGE.sub(" ", text)
    out += [f"{int(a)}-{int(b)}" for a, b in _RECEIPT_NO.findall(rest)]
    return list(dict.fromkeys(out))


def _read_txns(rows, head_row: int, heads: dict[str, int], out: Settlement, sheet: str = "", src: str = "") -> None:
    c_kind = _col(heads, "구분")
    c_y, c_m, c_d = _col(heads, "연", "년", exact=True), _col(heads, "월", exact=True), _col(heads, "일", exact=True)
    first_col = min(heads.values()) if heads else 0
    c_date = _col(heads, "날짜", "일자", "거래일")
    c_biz, c_item, c_amt = _col(heads, "사업명"), _col(heads, "항목"), _col(heads, "금액")
    c_rec = _col(heads, "영수증")
    fund = next((w for w in SOURCES if w in squash(sheet)), "")  # 시트 이름이 '기금'이면 그 구역
    kind, last_biz = "", ""
    for r in sorted(rows):  # 머리줄 위의 '자치비' 구역 줄
        if r >= head_row:
            break
        vals = [v for v in rows[r].values() if v not in (None, "")]
        if len(vals) == 1 and isinstance(vals[0], str) and len(vals[0]) <= 20 and r > min(rows):
            fund = _text(vals[0])
    for r in sorted(rows):
        if r <= head_row:
            continue
        row = rows[r]
        get = lambda c: row.get(c) if c is not None else None  # noqa: E731
        label = squash(_text(get(c_kind)))
        if label in TXN_KIND:
            kind = TXN_KIND[label]
        biz, amt = _text(get(c_biz)), _num(get(c_amt))
        if squash(biz) == "사업명" or any(isinstance(v, str) and squash(v) in TOTAL_WORDS for v in row.values()):
            last_biz = ""
            continue  # 구역마다 되풀이한 머리줄, '계'·'합계' 줄은 거래가 아니다 (리뷰 M5)
        if len(out.txns) >= MAX_TXNS:
            out.truncated = True
            break
        if not biz and amt is None:
            first = [(c, v) for c, v in sorted(row.items()) if v not in (None, "")]
            # 구역 머리줄('자치비')은 첫 열에만 — 거래자·비고 칸에만 글이 있는 줄의 이름이 구역으로 실려 응답에 나갔다 (리뷰 12-03)
            if len(first) == 1 and isinstance(first[0][1], str) and not label and first[0][0] <= first_col and len(first[0][1]) <= 20:
                fund, last_biz = _text(first[0][1]), ""
            continue  # 연도만 미리 적힌 빈 줄
        biz = last_biz = _inherit(biz, last_biz)
        if c_date is not None and get(c_date):
            raw = _text(get(c_date))
            packed = _DATE8.fullmatch(squash(raw))
            nums = list(packed.groups()) if packed else re.findall(r"\d{1,4}", raw)[:3]
            iso, text = _date(*(nums + [None] * 3)[:3]) if len(nums) == 3 else ("", raw)
        else:
            iso, text = _date(get(c_y), get(c_m), get(c_d))
        rec_text = _text(get(c_rec))
        out.txns.append(Txn(fund=fund, kind=kind, date=iso, date_text=text, business=biz, item=_text(get(c_item)),
                            amount=amt, receipts=[] if _EXCEL_DATE.fullmatch(rec_text) else receipt_ids(rec_text)[:100],
                            receipts_text=rec_text[:200], row=r, sheet=sheet, src=src, c_rec=c_rec or 0))


def _at(t: Txn) -> str:
    return f"{t.sheet or '사업별 회계'} {t.row}행"


def _f(code: str, level: str, title: str, detail: str = "", where: str = "") -> Finding:
    return Finding(code=code, level=level, title=title, detail=detail, basis=BASIS, where=where[:200])


def check_settlement(s: Settlement) -> list[Finding]:
    out: list[Finding] = []
    if s.truncated:
        out.append(_f("settle-truncated", "확인 필요", "정산서가 너무 커서 앞부분만 읽었어요", "뒤쪽 줄은 대조하지 않았어요. 쓰지 않는 시트·행을 지우고 다시 올려 주세요."))
    if not s.has_budget:
        out.append(_f("settle-no-budget", "보완 필요", "‘예산안 수입지출’ 표를 찾지 못했어요",
                      "‘구분 | 사업명 | 항목 | 예산안 | 수입금 | 지출금 | 차액 | 합계’ 머리줄이 있는 감사 정산서 양식에 써 주세요."))
    if not s.has_txns:
        out.append(_f("settle-no-txns", "보완 필요", "‘사업별 회계’ 표를 찾지 못했어요",
                      "입금·출금을 한 줄씩 적고 영수증번호(예: 1-1, 1-2)를 붙이는 시트가 필요해요."))
    this_year = date.today().year
    if s.title and _TEMPLATE_TITLE.search(s.title):
        out.append(_f("settle-title", "보완 필요", "정산서 제목이 양식 그대로예요", f"‘{s.title}’ — 연도·학기·기구명을 고쳐요.", s.title))
    elif s.title and any(int(y) < this_year - 1 for y in _YEAR_IN.findall(s.title)):
        out.append(_f("settle-title-year", "확인 필요", "정산서 제목의 연도를 확인해요",
                      f"‘{s.title}’ — 양식의 예시 연도를 그대로 두지 않았는지 봐요.", s.title))
    old = [t for t in s.txns if t.date and not this_year - 1 <= int(t.date[:4]) <= this_year + 1]
    if old:
        out.append(_f("settle-txn-year", "확인 필요", f"사업별 회계에 {old[0].date[:4]}년 거래가 {len(old)}줄 있어요",
                      "양식의 예시 연도를 그대로 두지 않았는지 연 칸을 확인해요.", ", ".join(_at(t) for t in old[:5])))
    if s.txns and not any(t.kind for t in s.txns):
        out.append(_f("settle-txn-kind", "보완 필요", "사업별 회계의 구분 칸에 입금·출금이 없어요",
                      "구분 칸에 ‘입금’·‘출금’을 적어야 사업별 출금 합계를 셀 수 있어요.", "사업별 회계"))

    for b in s.budget:
        where = f"{b.fund} {b.kind} {b.business or b.item} ({b.row}행)".strip()
        if b.budget is not None and b.expense is not None and b.diff is not None and b.diff != b.budget - b.expense:
            out.append(_f("settle-diff", "보완 필요", f"‘{b.business or b.item}’의 차액이 맞지 않아요",
                          f"예산안 {won(b.budget)} − 지출금 {won(b.expense)} = {won(b.budget - b.expense)}인데 {won(b.diff)}으로 적혔어요. 차액 칸은 양식의 함수를 그대로 두세요.", where))
        if b.kind == "지출" and b.expense and not b.business:
            out.append(_f("settle-no-business", "보완 필요", f"{b.row}행 지출에 사업명이 없어요", "사업명은 사업계획서와 같게 적어요.", where))
    sums: dict[tuple[str, str], int] = defaultdict(int)
    counted: set[tuple[str, str]] = set()
    for b in s.budget:
        sums[(b.fund, b.kind)] += (b.income if b.kind == "수입" else b.expense) or 0
        counted.add((b.fund, b.kind))
    for t in s.totals:
        if t.value is None or t.kind not in ("수입", "지출"):
            continue
        got = sums[(t.fund, t.kind)]
        if (t.fund, t.kind) in counted and got != t.value:
            out.append(_f("settle-total", "보완 필요", f"{t.fund} {t.kind} 계가 맞지 않아요".strip(),
                          f"{t.kind}금을 더하면 {won(got)}인데 계에는 {won(t.value)}으로 적혔어요. 합계 칸은 양식의 함수를 그대로 두세요.", f"{t.row}행"))

    for t in s.txns:
        where = f"{_at(t)} {t.business}"
        if not t.date:
            out.append(_f("settle-txn-date", "보완 필요", f"{_at(t)}의 날짜를 읽지 못했어요", f"‘{t.date_text}’ — 연·월·일 칸에 숫자로 적어요.", where))
        if t.amount is None:
            out.append(_f("settle-txn-amount", "보완 필요", f"{_at(t)}의 금액이 비었어요", where=where))
        if _EXCEL_DATE.fullmatch(t.receipts_text):
            mo, d = int(t.receipts_text[5:7]), int(t.receipts_text[8:10])
            was = f"{mo}-{d}"
            out.append(_f("settle-txn-receipt", "보완 필요", f"{_at(t)}의 영수증번호가 날짜로 바뀌었어요",
                          f"‘{t.receipts_text[:10]}’ — 엑셀이 ‘{was}’{josa(str(d), '을/를')} 날짜로 바꾼 것 같아요. 영수증번호 열의 셀 서식을 ‘텍스트’로 바꾸고 다시 적어요.", where))
        elif t.receipts_text and not t.receipts:
            out.append(_f("settle-txn-receipt", "보완 필요", f"{_at(t)}의 영수증번호 형식을 고쳐 주세요",
                          f"‘{t.receipts_text[:40]}’ — ‘사업번호-분류번호’(예: 2-1)로 적어요. 여러 장이면 ‘2-1, 2-2’처럼.", where))
        elif t.kind == "출금" and not t.receipts:
            out.append(_f("settle-txn-receipt", "보완 필요", f"{_at(t)} 출금에 영수증번호가 없어요",
                          "영수증 파일 이름과 같은 번호(예: 2-1)를 적어요. 여러 장이면 ‘2-1, 2-2’처럼.", where))

    # 사업별 회계 합 ↔ 예산안 수입지출 (사업 단위 — 결정적 비교)
    spent = defaultdict(int)
    for t in s.txns:
        if t.kind == "출금" and t.amount and t.business:
            spent[squash(t.business)] += t.amount
    planned = defaultdict(int)
    names = {}
    for b in s.budget:
        if b.kind == "지출" and b.business:
            planned[squash(b.business)] += b.expense or 0
            names[squash(b.business)] = b.business
    if s.has_budget and s.has_txns and not s.truncated and any(t.kind == "출금" for t in s.txns):
        for k, v in planned.items():
            if v and spent.get(k, 0) != v:
                out.append(_f("settle-business-sum", "보완 필요", f"‘{names[k]}’ 지출금이 사업별 회계와 달라요",
                              f"예산안 수입지출의 지출금은 {won(v)}, 사업별 회계 출금 합계는 {won(spent.get(k, 0))}이에요.", names[k]))
        for t in s.txns:
            if t.kind == "출금" and t.business and squash(t.business) not in planned:
                out.append(_f("settle-business-unknown", "확인 필요", f"사업별 회계의 ‘{t.business}’{josa(t.business, '이/가')} 예산안 수입지출에 없어요",
                              "두 시트의 사업명을 똑같이 맞춰요.", _at(t)))
                planned[squash(t.business)] = 0  # 같은 이름은 한 번만
    return out
