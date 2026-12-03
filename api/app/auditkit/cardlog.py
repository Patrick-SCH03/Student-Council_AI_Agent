"""금전출납부 원본(자치비·기금 카드 거래내역 조회서 엑셀) → 거래 [날짜, 금액, 가맹점].

은행·카드사마다 양식이 달라 머리줄 낱말로 열을 찾는다. 대조 열쇠는 날짜+금액뿐이고 가맹점은 화면 참고용(가린 뒤)이다.
통장식 내역(입금·출금이 한 표)은 출금만 읽고, 적요·내용 칸(입금자·받는 사람 이름이 들어간다)은 읽지 않는다.
"""

import re
from datetime import date

from pydantic import BaseModel, Field

from app.auditkit.grid import clean, squash
from app.auditkit.settle import _num, _sheet, _text
from app.privacy import mask_text

DATE_WORDS = ("이용일", "거래일", "승인일", "거래일시", "이용일시", "일자", "날짜", "거래일자")
# 금액 열은 '…액'으로 끝나는 머리줄만 — '입출금구분'의 '출금'을 금액 열로 잡지 않게 (리뷰 M4)
AMOUNT_WORDS = ("이용금액", "승인금액", "결제금액", "출금액", "출금금액", "찾으신금액", "지급액", "지급금액", "거래금액", "금액")
MERCHANT_WORDS = ("가맹점", "이용하신곳", "사용처", "거래처")  # 적요·내용은 사람 이름이 들어가 읽지 않는다
CANCEL_WORDS = ("취소", "승인구분", "상태")
DIRECTION_WORDS = ("입출금", "입지구분", "거래구분", "구분")
OUT_WORDS = ("출금", "지급", "찾으신금액")  # 출금 전용 열 — 값이 양수여도 출금이다
_DATE = re.compile(r"(20\d{2})\s?[.\-/년]\s?(\d{1,2})\s?[.\-/월]\s?(\d{1,2})")
_DATE8 = re.compile(r"(20\d{2})(\d{2})(\d{2})(?:\D|$)")
_DATE2 = re.compile(r"(?<!\d)(\d{2})\s?[.\-/]\s?(\d{1,2})\s?[.\-/]\s?(\d{1,2})(?!\d)")  # '26.04.03'
_UNIT = re.compile(r"\(원\)$|\[원\]$")
_DIRECTIONS = {"입금", "출금", "지급", "입금취소", "출금취소", "지급취소"}
MAX_TXNS = 3000


class CardTxn(BaseModel):
    date: str
    amount: int
    merchant: str = ""
    cancelled: bool = False


class CardLog(BaseModel):
    txns: list[CardTxn] = Field(default_factory=list, max_length=MAX_TXNS)
    found: bool = False
    truncated: bool = False
    skipped: int = 0  # 금액은 있는데 날짜를 못 읽어 뺀 줄 — 말없이 버리면 '카드에서 못 찾은 출금'으로 뒤집힌다 (파일럿)


def _iso(v) -> str:
    text = str(v).strip()
    if isinstance(v, float) and v.is_integer():
        text = str(int(v))
    m = _DATE.search(text) or _DATE8.match(text)
    year = int(m[1]) if m else 0
    if not m:
        m = _DATE2.search(text)
        if not m:
            return ""
        year = 2000 + int(m[1])
    try:
        return date(year, int(m[2]), int(m[3])).isoformat()
    except ValueError:
        return ""


def _direction_col(rows, head_row: int, heads: dict[int, str]) -> int | None:
    """입금·출금을 적는 열: 머리줄에 '입출금'·'구분' 등이 있고, 아래 값이 '입금'·'출금'인 열.
    값이 정확히 입금/출금인 열을 먼저 — '거래구분'(체크카드결제)이 '구분'(출금)보다 먼저 잡혀 결제 줄을 버렸다 (파일럿 12-03)."""
    best, score = None, 0
    for c, h in heads.items():
        if len(h) > 8 or not any(w in h for w in DIRECTION_WORDS):
            continue
        vals = [squash(_text(rows[r].get(c))) for r in sorted(rows) if r > head_row][:50]
        exact = sum(v in _DIRECTIONS for v in vals)
        loose = sum(("출금" in v or "입금" in v) for v in vals)
        s = exact * 2 + loose
        if s > score:
            best, score = c, s
    return best


def parse_cardlog(grid: dict) -> CardLog:
    log = CardLog(truncated=bool(grid.get("truncated")))
    for sheet in grid.get("sheets", []):
        rows = _sheet(sheet.get("cells", []))
        for r in sorted(rows)[:40]:
            # '출금(원)'·'승인금액(원)'의 단위 표시는 떼고 본다 (파일럿 12-03)
            heads = {c: _UNIT.sub("", squash(str(v))) for c, v in rows[r].items() if isinstance(v, str)}

            def pick(words, need_amount=False):
                for w in words:
                    for c, h in heads.items():
                        if w in h and len(h) <= 12 and (not need_amount or (h.endswith("액") or h in OUT_WORDS) and "입금" not in h and "잔액" not in h):
                            return c
                return None

            c_date, c_amt = pick(DATE_WORDS), pick(AMOUNT_WORDS + OUT_WORDS, need_amount=True)
            if c_date is None or c_amt is None:
                continue
            c_merchant, c_cancel = pick(MERCHANT_WORDS), pick(CANCEL_WORDS)
            c_dir = _direction_col(rows, r, heads)
            if c_dir is not None and c_cancel == c_dir:
                c_cancel = None
            cancel_head = heads.get(c_cancel, "") if c_cancel is not None else ""
            out_only = any(w in heads[c_amt] for w in OUT_WORDS)  # 출금 전용 열(입금은 다른 열)
            bank = any("잔액" in h for h in heads.values())  # 잔액 열이 있으면 통장식: 한 금액 열의 음수가 출금
            if (c_dir is not None or bank or out_only) and c_merchant is not None and "가맹점" not in heads[c_merchant]:
                c_merchant = None  # 통장식 내역의 거래처는 받는 사람(개인) 이름이다 — 읽지 않는다 (리뷰 12-03)
            log.found = True
            for rr in sorted(rows):
                if rr <= r:
                    continue
                row = rows[rr]
                iso, amt = _iso(row.get(c_date)), _num(row.get(c_amt))
                if not amt:
                    continue
                if not iso:
                    if not any(isinstance(v, str) and ("합계" in v or squash(v) in ("계", "소계", "총계")) for v in row.values()):
                        log.skipped += 1  # 끝의 합계 줄은 거래가 아니다
                    continue
                state = squash(_text(row.get(c_cancel))) if c_cancel is not None else ""
                said_cancel = "취소" in state or ("취소" in cancel_head and state.upper() in ("Y", "O", "예"))
                if c_dir is not None:
                    direction = squash(_text(row.get(c_dir)))
                    if "출금" not in direction and "지급" not in direction:
                        continue  # 통장식 내역의 입금은 대조하지 않는다
                    cancelled = "취소" in direction or said_cancel
                elif out_only:
                    cancelled = said_cancel
                elif bank:
                    if amt > 0:
                        continue  # 통장식 한 열 내역: 양수는 입금
                    cancelled = said_cancel
                else:
                    cancelled = amt < 0 or said_cancel  # 카드 내역: 음수는 취소
                log.txns.append(CardTxn(date=iso, amount=abs(amt), cancelled=cancelled,
                                        merchant=mask_text(clean(_text(row.get(c_merchant)))[:40]) if c_merchant else ""))
                if len(log.txns) >= MAX_TXNS:
                    log.truncated = True
                    return log
            break
    return log
