"""제출자료끼리 대조: 사업계획서 ↔ 영수증철 ↔ 영수증 파일 ↔ 정산서 ↔ 카드 거래내역 ↔ 영수증 사진.

오탐이 신뢰를 깎는다(사전 부검 12-03): '보완 필요'는 사업 단위 합계·번호처럼 결정적으로 갈리는 것만,
행 단위·사진·카드 대조는 '확인 필요'로 묶어서 한 건에 보인다. 이름이 어긋난 사업은 그 아래 대조를 건너뛴다.
"""

from collections import defaultdict
from datetime import date

from pydantic import BaseModel, Field

from app.auditkit.cardlog import CardLog
from app.auditkit.form import AuditForm
from app.auditkit.grid import josa, squash
from app.auditkit.settle import Settlement
from app.review.numbers import won
from app.review.models import Finding

BASIS = "정기감사 메뉴얼 3)·4)·6)"
DATE_SLACK = 3  # 카드 승인일과 정산서 날짜 차이 허용(일)
SHOW = 8


class FolderIndex(BaseModel):
    number: int | None = None
    name: str = Field(default="", max_length=200)
    files: list[str] = Field(default_factory=list, max_length=500)  # 영수증 파일 이름(확장자 뺀 것), 예: '2-1'


class ReceiptOcr(BaseModel):
    id: str = Field(max_length=20)
    total: int | None = None
    date: str = Field(default="", max_length=10)


class CrossIn(BaseModel):
    form: AuditForm | None = None
    settle: Settlement | None = None
    card: CardLog | None = None
    folders: list[FolderIndex] = Field(default_factory=list, max_length=100)
    ocr: list[ReceiptOcr] = Field(default_factory=list, max_length=1000)


def _f(code: str, level: str, title: str, detail: str = "", where: str = "") -> Finding:
    return Finding(code=code, level=level, title=title, detail=detail, basis=BASIS, where=where[:200])


def _listing(items: list[str]) -> str:
    head = ", ".join(items[:SHOW])
    return head + (f" 외 {len(items) - SHOW}건" if len(items) > SHOW else "")


def _no(text: str) -> str:
    """영수증철 분류번호 '01' → '1' (파일 이름 '1-01'과 같은 열쇠로)"""
    t = text.strip()
    return str(int(t)) if t.isdigit() else t


def _days(a: str, b: str) -> int | None:
    try:
        return abs((date.fromisoformat(a) - date.fromisoformat(b)).days)
    except ValueError:
        return None


def _near(a: str, b: str) -> bool:
    """같은 날(0일)도 맞는 것으로 — 0을 '날짜 없음'으로 보지 않게"""
    d = _days(a, b)
    return d is not None and d <= DATE_SLACK


def cross_check(body: CrossIn) -> list[Finding]:
    out: list[Finding] = []
    form, settle, card = body.form, body.settle, body.card
    names = [r.name for r in form.overview] if form else []
    keys = [squash(n) for n in names]

    # 정산서 사업명 ↔ 사업계획서
    bad_names: set[str] = set()
    if settle and keys:
        for b in settle.budget:
            k = squash(b.business)
            if b.kind == "지출" and b.business and k not in keys and k not in bad_names:
                bad_names.add(k)
                out.append(_f("settle-cross-name", "보완 필요", f"정산서의 ‘{b.business}’{josa(b.business, '이/가')} 사업계획서에 없어요",
                              "정산서 사업명은 전체 사업계획서의 사업명과 똑같이 적어요.", f"{b.row}행"))

    # 영수증철 합계 ↔ 정산서 지출금 (사업 단위)
    if form and settle and settle.has_budget and not settle.truncated:
        planned = defaultdict(int)
        for b in settle.budget:
            if b.kind == "지출" and b.business:
                planned[squash(b.business)] += b.expense or 0
        for book in form.receipts:
            k = squash(book.name)
            rows = [r for r in book.rows if r.amount is not None]
            if not rows or len(rows) < len(book.rows) or k not in planned or k in bad_names:
                continue  # 금액을 못 읽은 줄이 있으면 부분 합으로 '다르다'고 하지 않는다 (양식 점검이 따로 알린다)
            got = sum(r.amount for r in rows)  # type: ignore[misc]
            if got != planned[k]:
                out.append(_f("receipt-cross-total", "보완 필요", f"영수증철 ‘{book.name}’ 합계가 정산서 지출금과 달라요",
                              f"영수증철 지출 금액을 더하면 {won(got)}, 정산서 지출금은 {won(planned[k])}이에요.", book.name))

    # 영수증 폴더·파일 ↔ 영수증철
    all_files = {f for folder in body.folders for f in folder.files}
    books = {b.number: b for b in (form.receipts if form else []) if b.number}
    # 번호 없는 사업 폴더는 한 건으로 묶는다 — 폴더마다 내면 원인 하나가 열 건이 됐다 (파일럿 12-03)
    # 화면은 사업 폴더 꼴이 아닌 폴더 이름을 보내지 않는다(빈 이름) — 이름은 화면이 채운다 (리뷰 12-03 M4)
    unnumbered = [f.name for f in body.folders if f.number is None]
    if unnumbered:
        shown = [n for n in unnumbered if n]
        out.append(_f("receipt-folder-format", "보완 필요", f"사업번호가 없는 영수증 폴더 {len(unnumbered)}개",
                      (f"{_listing(shown)} — " if shown else "") + "사업별 폴더 이름은 ‘1 소프트웨어융합대학 여론조사’처럼 ‘사업번호 사업명’으로 적어요.", "영수증철"))
    if form and not form.receipts and (any(f.files for f in body.folders) or (settle and any(t.kind == "출금" for t in settle.txns))):
        out.append(_f("receipt-book-none", "확인 필요", "감사 자료 양식에서 영수증철 표를 찾지 못했어요",
                      "영수증 폴더·지출은 있는데 Ⅲ. 영수증철 표가 안 읽혔어요. 표 위에 ‘1. 사업명’을 두고, 머리줄을 ‘분류번호 | 구분 | 지출 금액’으로 적었는지 봐요."))
    for folder in body.folders:
        where = f"{folder.number or '?'} {folder.name}"
        if folder.number is None:
            continue
        if keys:
            if not 1 <= folder.number <= len(keys):
                out.append(_f("receipt-folder-number", "보완 필요", f"영수증 폴더 ‘{folder.number} {folder.name}’의 번호가 사업 수보다 커요",
                              f"전체 사업계획서에는 사업이 {len(keys)}개예요.", where))
            elif squash(folder.name) != keys[folder.number - 1]:
                out.append(_f("receipt-folder-name", "보완 필요", f"영수증 폴더 {folder.number}번 이름이 사업계획서와 달라요",
                              f"폴더는 ‘{folder.name}’, 전체 사업계획서 {folder.number}번째 사업은 ‘{names[folder.number - 1]}’{josa(names[folder.number - 1], '이에요/예요')}.", where))
        wrong = [f for f in folder.files if not f.startswith(f"{folder.number}-")]
        if wrong:
            out.append(_f("receipt-file-number", "보완 필요", f"‘{folder.number} {folder.name}’ 폴더에 다른 번호의 영수증이 있어요",
                          f"이 폴더의 영수증 파일 이름은 ‘{folder.number}-1’처럼 시작해요: {_listing(wrong)}", where))
        book = books.get(folder.number)
        if book:
            expected = {f"{folder.number}-{_no(r.no)}" for r in book.rows if r.no}
            missing = sorted(expected - set(folder.files), key=_order)
            extra = sorted(set(folder.files) - expected, key=_order)
            if missing:
                out.append(_f("receipt-file-missing", "보완 필요", f"‘{folder.number} {folder.name}’ 영수증 파일 {len(missing)}개가 없어요",
                              f"영수증철에는 있는데 파일이 없어요: {_listing(missing)}. 파일 이름을 ‘사업번호-분류번호’로 맞춰요.", where))
            if extra:
                out.append(_f("receipt-file-extra", "확인 필요", f"‘{folder.number} {folder.name}’ 폴더에 영수증철에 없는 파일이 있어요",
                              f"{_listing(extra)} — 영수증철 표에 분류번호를 더하거나 파일 이름을 고쳐요.", where))
        elif form and form.receipts:
            out.append(_f("receipt-book-missing", "확인 필요", f"영수증 폴더 ‘{folder.number} {folder.name}’에 맞는 영수증철 표가 없어요",
                          "감사 자료 양식 Ⅲ. 영수증철에 이 사업의 표를 더해요.", where))
    if body.folders and not unnumbered:
        numbered = {f.number for f in body.folders}
        for n, book in books.items():
            if n not in numbered and any(r.amount for r in book.rows):
                out.append(_f("receipt-folder-missing", "보완 필요", f"영수증철 ‘{n}. {book.name}’의 사업 폴더가 없어요",
                              f"3) 영수증철 폴더 안에 ‘{n} {book.name}’ 폴더를 만들고 영수증 사진을 ‘{n}-1’부터 이름 붙여 넣어요.", book.name))

    # 사업별 회계 영수증번호 ↔ 파일
    if settle and body.folders:
        lost = [f"{t.row}행 {r}" for t in settle.txns for r in t.receipts if r not in all_files]
        if lost:
            out.append(_f("settle-cross-receipt", "보완 필요", f"사업별 회계의 영수증번호 {len(lost)}개에 맞는 파일이 없어요",
                          f"{_listing(lost)} — 영수증 파일 이름과 같은 번호를 써요.", "사업별 회계"))

    # 영수증 사진에서 읽은 금액
    read = {o.id: o for o in body.ocr if o.total}
    if read and form:
        off = []
        for book in form.receipts:
            for r in book.rows:
                o = read.get(f"{book.number}-{_no(r.no)}")
                if o and r.amount is not None and o.total != r.amount:
                    off.append(f"{book.number}-{r.no}(표 {won(r.amount)} · 사진 {won(o.total)})")
        if off:
            out.append(_f("receipt-ocr-amount", "확인 필요", f"영수증 사진 금액이 영수증철과 다른 것 {len(off)}건",
                          f"{_listing(off)}. 사진을 AI가 읽은 값이라 틀릴 수 있어요 — 원본 영수증과 직접 비교해 주세요.", "영수증철"))
    if read and settle:
        off = []
        # 같은 영수증(묶음)을 여러 줄이 나눠 적으면(품목별) 그 줄들을 합쳐 한 번만 비교한다 (리뷰 L6)
        groups: dict[tuple[str, ...], list] = defaultdict(list)
        for t in settle.txns:
            if t.kind == "출금" and t.amount and t.receipts and all(r in read for r in t.receipts):
                groups[tuple(sorted(t.receipts))].append(t)
        for ids, ts in groups.items():
            got = sum(read[r].total for r in ids)  # type: ignore[misc]
            table = sum(t.amount for t in ts)
            if got != table:
                rows = ", ".join(f"{t.row}" for t in ts[:4])
                off.append(f"{rows}행({', '.join(ids)}: 표 {won(table)} · 사진 {won(got)})")
        if off:
            out.append(_f("settle-ocr-amount", "확인 필요", f"사업별 회계 금액이 영수증 사진과 다른 것 {len(off)}건",
                          f"{_listing(off)}. 할인·부분 환불이면 비고에 적어 두세요. 사진은 AI가 읽은 값이에요.", "사업별 회계"))

    # 카드 거래내역 ↔ 사업별 회계 출금 (날짜±3일 + 금액)
    if card and card.found and card.txns and settle and settle.has_txns:
        approved = [t for t in card.txns if not t.cancelled]
        gone: set[int] = set()
        same: dict[int, list[int]] = defaultdict(list)
        for i, t in enumerate(approved):
            same[t.amount].append(i)
        for c in (t for t in card.txns if t.cancelled):  # 승인 + 취소 한 쌍은 뺀다
            pair = next((i for i in same.get(c.amount, []) if i not in gone and approved[i].date <= c.date), None)
            if pair is not None:
                gone.add(pair)
        live = [t for i, t in enumerate(approved) if i not in gone]
        used: set[int] = set()
        unmatched = []
        by_amount: dict[int, list[int]] = defaultdict(list)
        for i, c in enumerate(live):
            by_amount[c.amount].append(i)
        for t in settle.txns:
            if t.kind != "출금" or not t.amount or not t.date:
                continue
            hit = next((i for i in by_amount.get(t.amount, []) if i not in used
                        and _near(live[i].date, t.date)), None)
            if hit is None:
                unmatched.append(f"{t.date} {won(t.amount)}({t.business or t.row})")
            else:
                used.add(hit)
        if unmatched:
            out.append(_f("card-unmatched-settle", "확인 필요", f"카드 거래내역에서 찾지 못한 출금 {len(unmatched)}건",
                          f"{_listing(unmatched)}. 계좌이체·현금이면 통장 사본으로 확인돼요. 카드라면 날짜·금액을 거래내역과 맞춰요.", "사업별 회계"))
        extra = [f"{c.date} {won(c.amount)}{(' ' + c.merchant) if c.merchant else ''}" for i, c in enumerate(live) if i not in used]
        if extra:
            out.append(_f("card-unmatched-card", "확인 필요", f"정산서에 없는 카드 사용 {len(extra)}건",
                          f"{_listing(extra)}. 사업별 회계에 빠졌는지, 다른 기간·다른 카드 거래인지 확인해요.", "금전출납부"))
        if card.truncated:
            out.append(_f("card-truncated", "확인 필요", "카드 거래내역이 많아 앞부분만 대조했어요", "기간을 나눠 다시 받아 올려 주세요."))
    return out


def _order(file_id: str) -> tuple[int, ...]:
    try:
        return tuple(int(x) for x in file_id.split("-"))
    except ValueError:
        return (10**6,)
