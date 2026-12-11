"""정기감사 대비 '고치는 방법' — 점검 사항 하나를 고칠 때 모델에 보여 줄 자료 글.

화면은 점검 때 받은 구조(양식·정산서)를 그대로 다시 보내고, 서버가 글로 펼친다 — 파일 원본·파일 이름은 받지 않는다.
LLM이 옮긴 구절은 이 글에 실제로 있어야 화면에 나간다(`review.service.fix`의 거르기를 같이 쓴다).
폴더·파일 이름·자료끼리 대조 지적은 자료 글이 없어 고치는 방법을 만들지 않는다(화면도 버튼을 보이지 않는다).
'표가 없어요'처럼 고칠 원문이 없는 구조 지적도 뺀다 — 할 일만 되풀이하는 호출이 된다(리뷰 12-11).
"""

import re

from app.auditkit.form import AuditForm
from app.auditkit.settle import Settlement
from app.privacy import hide_student_ids

MAX_TEXT = 12_000  # 한글 1만 2천 자 ≈ 8천 토큰 — Haiku 5.5 단가로 건당 약 $0.001 안쪽
MAX_WORDS = 30

# 고치는 방법을 만드는 점검 — 화면 `web/src/lib/auditkit-model.ts`의 FIX_CODES와 같아야 한다(회귀 테스트가 대조)
FORM_CODES = frozenset({
    "form-detail-empty", "form-detail-missing", "form-detail-name", "form-detail-order", "form-detail-period",
    "form-detail-short", "form-detail-unknown", "form-overview-blank", "form-overview-dup",
    "form-overview-month", "form-overview-order", "form-rating", "pledge-empty",
    "receipt-amount", "receipt-empty", "receipt-name", "receipt-number", "receipt-seq", "receipt-source", "receipt-title",
})
SETTLE_CODES = frozenset({
    "settle-business-sum", "settle-business-unknown", "settle-diff", "settle-no-business",
    "settle-title", "settle-title-year", "settle-total", "settle-txn-amount", "settle-txn-date", "settle-txn-kind",
    "settle-txn-receipt", "settle-txn-year",
})


def fix_kind(code: str) -> str | None:
    return "form" if code in FORM_CODES else "settle" if code in SETTLE_CODES else None


def _won(v: int | None) -> str:
    return "" if v is None else f"{v:,}원"


def _join(*xs: object) -> str:
    return " | ".join(str(x) if x not in (None, "") else "-" for x in xs)


def _cell(text: str, n: int = 600) -> str:
    """글 칸 — 줄바꿈을 펴고, 학번은 가린다(거래 항목·사업내용에 환급·장학금 대상자가 적힌다). 금액 원문 칸에는 쓰지 않는다."""
    text = hide_student_ids(" ".join(str(text).split()))  # 자르기 전에 — 경계에 걸린 학번이 7자리로 남지 않게
    return text if len(text) <= n else text[: n - 1] + "…"


def has_data(kind: str, form: AuditForm | None, settle: Settlement | None) -> bool:
    if kind == "form":
        return bool(form and (form.overview or form.details or form.receipts or form.pledges))
    return bool(settle and (settle.budget or settle.totals or settle.txns))


def form_lines(form: AuditForm) -> list[str]:
    out = []
    if form.overview:
        out += ["[전체 사업계획서 및 평가서] 순번 | 시기 | 사업명 | 일정 | 평가"]
        out += [_join(r.no, _cell(r.period, 200), _cell(r.name, 200), _cell(r.schedule, 200), _cell(r.rating, 100)) for r in form.overview]
    for d in form.details:
        out.append(f"[세부 사업계획서 및 평가서: {_cell(d.name, 200) or '(사업명 없음)'}]")
        out.append(f"시기: {_cell(d.period, 200) or '(빈칸)'}")
        out += [f"{k}: {_cell(v) or '(빈칸)'}" for k, v in d.fields.items()]
    for b in form.receipts:
        name = _cell(b.name, 200)
        title = f"{b.number}. {name}" if b.number is not None else (name or "(제목 없음)")
        out.append(f"[영수증철 {title}] 분류번호 | 구분 | 지출 금액")
        out += [_join(r.no, _cell(r.source, 200), " ".join(str(r.amount_text).split())[:100]) for r in b.rows]
    for p in form.pledges:
        out.append(f"[공약평가서: {_cell(p.name, 200) or '(공약명 없음)'}] 빈 칸: {', '.join(p.empty) or '없음'}")
    return out


def settle_lines(settle: Settlement) -> list[str]:
    out = [f"[정산서] 제목: {_cell(settle.title, 200) or '(없음)'}"]
    if settle.budget:
        out.append("[예산안 수입지출] 행 | 재원 | 수입/지출 | 사업 | 항목 | 예산 | 수입 | 지출 | 차액")
        out += [_join(f"{r.row}행", _cell(r.fund, 100), r.kind, _cell(r.business, 200), _cell(r.item, 200),
                      _won(r.budget), _won(r.income), _won(r.expense), _won(r.diff))
                for r in settle.budget]
    if settle.totals:
        out.append("[계·합계] 행 | 재원 | 수입/지출 | 금액")
        out += [_join(f"{t.row}행", _cell(t.fund, 100), t.kind, _won(t.value)) for t in settle.totals]
    if settle.txns:
        out.append("[사업별 회계(거래)] 행 | 시트 | 재원 | 입금/출금 | 날짜 | 사업 | 항목 | 금액 | 영수증번호")
        out += [_join(f"{t.row}행", _cell(t.sheet, 60), _cell(t.fund, 100), t.kind, _cell(t.date_text or t.date, 60),
                      _cell(t.business, 200), _cell(t.item, 200), _won(t.amount), _cell(t.receipts_text, 200))
                for t in settle.txns]
    return out


_WORD = re.compile(r"[가-힣A-Za-z0-9]{2,}")
_ROW = re.compile(r"(\d{1,6})행")
_ROW_WORD = re.compile(r"\d+행")
_NAMED = re.compile(r"‘([^’]{1,80})’")


def _pick(lines: list[str], about: str) -> str:
    """길면 고를 줄: 머리줄([…])은 늘, 그다음 지적이 가리키는 행('905행')·같은 표 묶음·지적 낱말이 많이 든 줄.

    '자치비'·'지출'처럼 모든 줄에 있는 낱말은 변별이 안 되므로 드문 낱말일수록 무겁게 센다(리뷰 12-11 — 905행이 잘려 나갔다).
    """
    rows = tuple(f"{n}행 |" for n in _ROW.findall(about)[:5])
    words = list(dict.fromkeys(w for w in _WORD.findall(about) if not _ROW_WORD.fullmatch(w)))[:MAX_WORDS]
    names = [n.strip() for n in _NAMED.findall(about) if n.strip()][:5]  # 지적 제목의 ‘사업명’
    weight = {w: 1 / (sum(w in line for line in lines) or 1) for w in words}
    score = [sum(weight[w] for w in words if w in line) + (100 if rows and line.startswith(rows) else 0) for line in lines]
    # 양식: 지적이 가리키는 세부 표·영수증철은 묶음째 앞에 — 머리줄에 ‘사업명’이 통째로 있는 것(흔한 이름도, 리뷰 12-11 N2)
    block, boost = -1, []
    for i, line in enumerate(lines):
        if line.startswith("["):
            block = i
        boost.append(10 if block >= 0 and any(n in lines[block] for n in names) else 0)
    rank = sorted(range(len(lines)), key=lambda i: (not lines[i].startswith("["), -(score[i] + boost[i]), i))
    keep, size = set(), 0
    for i in rank:
        if size + len(lines[i]) + 1 > MAX_TEXT:
            continue
        keep.add(i)
        size += len(lines[i]) + 1
    return "\n".join(lines[i] for i in sorted(keep))


def context_text(kind: str, form: AuditForm | None, settle: Settlement | None, about: str) -> str:
    """자료 글. 낱말 수 × 줄 수만큼 돌므로 about은 400자로 묶고, 호출 쪽은 스레드에서 부른다."""
    if not has_data(kind, form, settle):
        return ""
    lines = form_lines(form) if kind == "form" else settle_lines(settle)
    if sum(len(x) + 1 for x in lines) <= MAX_TEXT:
        return "\n".join(lines)
    return _pick(lines, about[:400])


# 금액 대조에서 양쪽 글 모두 뺄 숫자: 서버가 붙인 행 번호, 날짜(연·월·일), 연도 — '250행'·'2026.3.4'가 '250원'·'2,026원'을
# 통과시키지 않고, '연 칸을 2026으로'는 버리지 않게(리뷰 12-11 N1). 금액 숫자를 자르지 않도록 앞뒤 숫자 경계를 둔다(N3)
_B, _E = r"(?<![\d,])", r"(?!\d)"
_ROW_LABEL = re.compile(_B + r"\d{1,6}행")
_DATE = re.compile(
    _B + r"(?:\d{2,4}\s?[.\-/년]\s?\d{1,2}\s?[.\-/월]\s?\d{1,2}" + _E + r"\s?일?"
    r"|\d{1,2}\s?[./월]\s?\d{1,2}" + _E + r"\s?일?|\d{1,2}\s?월)"
)
_YEAR = re.compile(_B + r"20\d{2}" + _E + r"(?!\s?(?:원|만|천|백|억|%))")


def numbers_text(text: str) -> str:
    return _YEAR.sub(" ", _DATE.sub(" ", _ROW_LABEL.sub(" ", text)))


# 서버가 붙인 표시만 — 사용자 원문의 '간식|음료'·'[1차] 간식'·'12행사'는 그대로 둔다(N5)
_HEADS = "정산서|예산안 수입지출|계·합계|사업별 회계|전체 사업계획서|세부 사업계획서|영수증철|공약평가서"
_SERVER_MARK = re.compile(
    r"\(빈칸\)|\(사업명 없음\)|\(제목 없음\)|\(공약명 없음\)| \| |^\s*\d{1,6}행\s*\||^\s*\[(?:" + _HEADS + ")"
)


def server_made(quote: str) -> bool:
    """서버가 펼치며 붙인 표시(칸 구분 '|'·행 번호·'(빈칸)'·머리줄)가 든 구절 — 사용자 문서의 원문이 아니다."""
    return bool(_SERVER_MARK.search(quote))
