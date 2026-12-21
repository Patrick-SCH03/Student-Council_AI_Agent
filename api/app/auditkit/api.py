"""정기감사 대비 API (학교 계정 로그인 필요). 원본·결과는 저장하지 않고, 지표에는 경로·시간·비용만 남긴다.

POST /api/audit-kit/read?type=form|settle|card&ext=hwp   본문 = 파일 → 구조 + 점검 (격리 프로세스, LLM 없음)
                                                         정산서는 고칠 칸 목록(fixes)도 — 엑셀은 화면이 원본 사본에 고친다
                                                         양식은 고친 Word 재료(draft: 칸 배치 그대로의 표 + 고칠 칸)도
POST /api/audit-kit/draft                                세부 표 칸 하나 + 사용자 메모 → 그 칸 초안 (LLM, 하루 한도)
POST /api/audit-kit/fix                                  점검 사항 하나 + 점검 때 받은 구조 → 고칠 구절·초안·할 일 (LLM, 하루 한도)
POST /api/audit-kit/receipt                              본문 = 영수증 사진 → 금액·날짜·상호 (LLM, 한 사람 한 장씩)
POST /api/audit-kit/content                              세부 사업 사업내용 → 빠진 것 질문 (LLM)
POST /api/audit-kit/cross                                읽은 구조들 + 영수증 폴더 목록 → 대조 점검 (계산만)

파일 이름은 받지 않는다(개인 이름이 들어 있을 수 있다) — 확장자만 받는다.
2026-12-03 오픈(사용자 결정) — 학교 계정이면 누구나 쓴다. 다시 닫으려면 OPEN = False와 화면의 nav.soon을 함께 되돌린다
(화면만 가리면 다른 계정이 직접 부를 수 있다, 리뷰 12-03 M1).
"""

import asyncio
from typing import Literal
from weakref import WeakValueDictionary

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from app.auditkit import ai
from app.auditkit.cardlog import parse_cardlog
from app.auditkit.cross import CrossIn, cross_check
from app.auditkit.fix_text import context_text, fix_kind, has_data, numbers_text, server_made
from app.auditkit.form import DETAIL_FIELDS, AuditForm, check_form, parse_form
from app.auditkit.form_fix import form_draft
from app.auditkit.settle import Settlement, check_settlement, parse_settlement
from app.auditkit.settle_fix import settle_fixes
from app import db
from app.auth import current_user, origin_guard, require_role
from app.config import MOCK_MODE
from app.quota import llm_slots, metered
from app.review import prompts, service
from app.review.api import _huge, _turns
from app.review.extract import MAX_BYTES, UnsupportedFile
from app.review.isolate import ParserCrash, TooHeavy, extract_grid
from app.review.models import BudgetDoc, Finding

OPEN = True
member = current_user if OPEN else require_role("admin")
router = APIRouter(prefix="/api/audit-kit", dependencies=[Depends(origin_guard)])

READ_LIMIT = 60  # 사용자당 하루 파일 읽기 (양식·정산서·출납부 — 고쳐서 다시 올리는 것까지)
RECEIPT_LIMIT = 400  # 사용자당 하루 영수증 사진 (장당 약 $0.0002)
CONTENT_LIMIT = 20  # 사용자당 하루 사업내용 점검 (회당 약 $0.002)
DRAFT_LIMIT = 40  # 사용자당 하루 세부 표 칸 초안 (건당 약 $0.0005)
FIX_LIMIT = 60  # 사용자당 하루 '고치는 방법' (자료 글 1만 2천 자 상한 — 건당 약 $0.0003~0.001)
FIX_MESSAGE = "오늘 '고치는 방법' 한도를 다 썼어요. 내일 다시 이용해 주세요."
DRAFT_MESSAGE = "오늘 AI 초안 한도를 다 썼어요. 내일 다시 이용해 주세요."
LIMIT_MESSAGE = "오늘 정기감사 점검 한도를 다 썼어요. 내일 다시 이용해 주세요."
RECEIPT_MESSAGE = "오늘 영수증 읽기 한도를 다 썼어요. 내일 다시 이용해 주세요."
TOO_BIG = "파일이 너무 커요. 15MB 이하로 올려 주세요."
MAX_CROSS_JSON = 900_000

_EXT = {"hwp", "hwpx", "docx", "xlsx", "xlsm"}
_WANT = {"form": ("hwp", "hwpx", "docx"), "settle": ("xlsx",), "card": ("xlsx",)}
_WRONG = {
    "form": "감사 자료 양식은 한글(.hwp·.hwpx)이나 워드 파일로 올려 주세요.",
    "settle": "정산서는 엑셀(.xlsx) 파일로 올려 주세요.",
    "card": "카드 거래내역은 엑셀(.xlsx)로 올려 주세요. 은행에서 받은 .xls는 엑셀에서 ‘다른 이름으로 저장 → .xlsx’ 해 주세요.",
}
# 영수증은 한 사람이 한 번에 한 장 — 수백 장을 한꺼번에 보내 업무 도구 LLM 자리(3개)를 혼자 잡지 못하게
_receipt_turns: WeakValueDictionary[int, asyncio.Lock] = WeakValueDictionary()


async def _body(request: Request, limit: int, message: str) -> bytes:
    if int(request.headers.get("content-length") or 0) > limit:
        raise HTTPException(status_code=413, detail=message)
    data = await request.body()
    if len(data) > limit:
        raise HTTPException(status_code=413, detail=message)
    return data


@router.post("/read")
async def read(
    request: Request,
    type: Literal["form", "settle", "card"] = Query(),  # noqa: A002 — 화면과 같은 이름
    ext: str = Query(min_length=2, max_length=5),
    user: dict = Depends(member),
) -> dict:
    ext = ext.lower().lstrip(".")
    if ext not in _EXT:
        raise HTTPException(status_code=422, detail=_WRONG[type])
    if ext not in _WANT[type] and not (type != "form" and ext == "xlsm"):
        raise HTTPException(status_code=422, detail=_WRONG[type])
    turn = _turns.setdefault(user["id"], asyncio.Lock())
    if turn.locked():  # 본문(15MB)을 읽기 전에 돌려보낸다 — 한 계정이 수십 개를 쌓아 메모리를 잡지 못하게 (리뷰 L1)
        raise HTTPException(status_code=429, detail="파일은 한 번에 하나씩 읽어요. 앞 파일이 끝나면 다시 시도해 주세요.")
    try:
        # 양식·정산서 읽기는 규칙 점검뿐(LLM 없음) — 하루 비용 상한에 걸리지 않는다
        async with metered(user, "review-audit-read", READ_LIMIT, LIMIT_MESSAGE, free=(UnsupportedFile, ParserCrash, HTTPException),
                           paid=False):
            data = await _body(request, MAX_BYTES, TOO_BIG)
            async with turn:
                async with service._parse_slots:
                    grid = await asyncio.to_thread(extract_grid, f"upload.{ext}", data)
                # 해석·점검도 이벤트 루프 밖에서, 같은 사람의 차례 안에서 (리뷰 H1)
                return await asyncio.to_thread(_analyze, type, grid)
    except (UnsupportedFile, TooHeavy) as e:
        # 문서 검토의 'PDF로 올려 주세요'는 여기선 맞지 않는다 — 정기감사는 엑셀·한글·워드만 읽는다 (파일럿 12-03)
        detail = str(e).replace("다시 저장하거나 PDF로 올려 주세요.", "엑셀·한글에서 .xlsx·.hwpx·.docx로 다시 저장해 올려 주세요.")
        raise HTTPException(status_code=422, detail=detail) from e
    except ParserCrash as e:
        raise HTTPException(status_code=503, detail=str(e)) from e


def _analyze(kind: str, grid: dict) -> dict:
    out = _analyze_kind(kind, grid)
    db.record_findings(f"review-audit-{kind}", out["findings"])  # 종류별 건수만 (내용 없음)
    return out


def _analyze_kind(kind: str, grid: dict) -> dict:
    if kind == "form":
        blocks = grid.get("blocks", [])
        form = parse_form(blocks)
        findings = check_form(form)
        if grid.get("truncated") or form.truncated:
            findings.insert(0, Finding(code="form-truncated", level="확인 필요", title="양식이 너무 길어 앞부분만 읽었어요",
                                       detail="뒤쪽 표는 점검하지 않았어요."))
        # 고친 Word 재료 — 화면이 고른 칸만 바꿔 새 .docx를 만든다(한글 원본은 고쳐 쓰지 못한다)
        return {"form": form, "findings": findings, "draft": form_draft(blocks, form, bool(grid.get("truncated")))}
    if kind == "settle":
        settle = parse_settlement(grid)
        findings = [Finding(**f) for f in grid.get("findings", [])] + check_settlement(settle)
        return {"settle": settle, "findings": findings, "fixes": settle_fixes(settle)}  # 고칠 칸만 — 엑셀은 화면이 고친다
    card = parse_cardlog(grid)
    findings = []
    if not card.found:
        findings.append(Finding(code="card-no-header", level="확인 필요", title="거래내역 표의 머리줄을 찾지 못했어요",
                                detail="‘이용일·이용금액·가맹점’ 같은 머리줄이 있는 거래내역 조회서 엑셀을 올려 주세요."))
    elif not card.txns:
        findings.append(Finding(code="card-empty", level="확인 필요", title="거래내역에서 거래를 읽지 못했어요",
                                detail="날짜·금액 칸을 읽지 못해 카드 대조를 건너뛰었어요. 은행·카드사에서 받은 원본 엑셀을 그대로 올려 주세요."))
    if card.found and card.skipped:
        findings.append(Finding(code="card-skipped", level="확인 필요", title=f"날짜를 읽지 못한 거래 {card.skipped}줄은 대조하지 않았어요",
                                detail="연도가 빠진 날짜(‘03.05’)일 수 있어요. 은행·카드사에서 받은 원본 엑셀을 그대로 올려 주세요."))
    return {"card": card, "findings": findings}


@router.post("/receipt")
async def receipt(request: Request, user: dict = Depends(member)) -> dict:
    data = await _body(request, ai.RECEIPT_MAX_BYTES, "사진이 너무 커요. 5MB 이하로 올려 주세요.")
    try:
        ai.sniff_image(data)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    turn = _receipt_turns.setdefault(user["id"], asyncio.Lock())
    if turn.locked():
        raise HTTPException(status_code=429, detail="영수증은 한 장씩 차례로 읽어요. 잠시 후 다시 시도해 주세요.")
    try:
        async with turn, metered(user, "review-audit-receipt", RECEIPT_LIMIT, RECEIPT_MESSAGE) as usage, llm_slots:
            return await ai.read_receipt(data, usage.add)
    except HTTPException:
        raise
    except Exception as e:  # noqa: BLE001 — 한 장이 실패해도 나머지 점검은 이어 간다
        raise HTTPException(status_code=503, detail="영수증을 읽지 못했어요.") from e


class ContentItem(BaseModel):
    name: str = Field(max_length=200)
    content: str = Field(max_length=3000)
    evaluation: str = Field(default="", max_length=2000)


class ContentIn(BaseModel):
    details: list[ContentItem] = Field(min_length=1, max_length=30)


@router.post("/content")
async def content(body: ContentIn, user: dict = Depends(member)) -> dict:
    items = [d.model_dump() for d in body.details if d.name.strip() and d.content.strip()]
    if not items:
        return {"questions": {}, "mock": MOCK_MODE}
    try:
        async with metered(user, "review-audit-content", CONTENT_LIMIT, LIMIT_MESSAGE) as usage, llm_slots:
            questions = await ai.check_content(items, usage.add)
    except HTTPException:
        raise
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=503, detail="사업내용 점검을 하지 못했어요. 양식 점검 결과는 그대로 볼 수 있어요.") from e
    return {"questions": questions, "mock": MOCK_MODE}


class DraftIn(BaseModel):
    name: str = Field(default="", max_length=200)  # 사업명이 빈 세부 표도 다듬을 수 있게 (리뷰 L5)
    period: str = Field(default="", max_length=200)
    field: Literal[DETAIL_FIELDS]  # type: ignore[valid-type]
    fields: dict[str, str] = Field(default_factory=dict, max_length=4)
    notes: str = Field(default="", max_length=800)


@router.post("/draft")
async def draft(body: DraftIn, user: dict = Depends(member)) -> dict:
    if any(k not in DETAIL_FIELDS or len(v) > 3000 for k, v in body.fields.items()):
        raise HTTPException(status_code=422, detail="칸 글이 너무 길어요.")
    if not body.notes.strip() and not body.fields.get(body.field, "").strip():
        raise HTTPException(status_code=422, detail="무엇을 했는지 메모를 짧게 적어 주세요.")
    try:
        async with metered(user, "review-audit-draft", DRAFT_LIMIT, DRAFT_MESSAGE) as usage, llm_slots:
            text = await ai.draft_field(body.name, body.period, body.fields, body.field, body.notes, usage.add)
    except HTTPException:
        raise
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=503, detail="초안을 만들지 못했어요. 잠시 후 다시 시도해 주세요.") from e
    return {"text": text, "mock": MOCK_MODE}


class FixIn(BaseModel):
    finding: Finding
    others: list[Finding] = Field(default_factory=list, max_length=30)  # 같은 자료의 다른 점검 사항
    form: AuditForm | None = None
    settle: Settlement | None = None


@router.post("/fix")
async def fix(body: FixIn, user: dict = Depends(member)) -> dict:
    """문서 검토의 '고치는 방법'과 같은 거르기(구절은 자료에 있어야, 숫자는 지적·자료에 있는 것만) — 프롬프트만 제출 자료용"""
    if len(body.model_dump_json()) > MAX_CROSS_JSON:
        raise HTTPException(status_code=413, detail="자료가 너무 커요. 다시 점검한 뒤 시도해 주세요.")
    if _huge(body.model_dump()):
        raise HTTPException(status_code=422, detail="금액이 너무 커요. 표의 숫자를 확인해 주세요.")
    # 지적 글은 서버가 만든 것이라 짧다 — 길면 화면이 보낸 게 아니다(자료 고르기가 낱말 수만큼 돈다, 리뷰 12-11)
    if any(len(f.title) > 300 or len(f.where) > 300 or len(f.detail) > 2000 or len(f.basis) > 300
           for f in (body.finding, *body.others)):
        raise HTTPException(status_code=422, detail="점검 사항 글이 너무 길어요.")
    kind = fix_kind(body.finding.code)
    if kind is None:
        raise HTTPException(status_code=422, detail="이 점검 사항은 고치는 방법을 만들지 않아요.")
    if not has_data(kind, body.form, body.settle):
        raise HTTPException(status_code=422, detail="점검한 자료가 없어요. 다시 점검한 뒤 시도해 주세요.")
    others = [o for o in body.others if fix_kind(o.code) == kind]
    about = f"{body.finding.title} {body.finding.where}"
    try:
        async with metered(user, "review-audit-fix", FIX_LIMIT, FIX_MESSAGE) as usage, llm_slots:
            text = await asyncio.to_thread(context_text, kind, body.form, body.settle, about)
            out, _ = await service.fix(body.finding, BudgetDoc(title=""), text, usage, others,
                                       system=prompts.AUDIT_FIX_SYSTEM, numbers=numbers_text)
    except HTTPException:
        raise
    except Exception as e:  # noqa: BLE001 — 점검 결과는 화면에 그대로 남는다
        raise HTTPException(status_code=503, detail="고치는 방법을 만들지 못했어요. 잠시 후 다시 시도해 주세요.") from e
    if out.quote and server_made(out.quote):
        out.quote = ""  # '|'·행 번호·'(빈칸)'은 서버가 붙인 표시 — 문서 원문으로 보여 주지 않는다(고쳐 쓴 글은 넣을 글로 남김)
    return {**out.model_dump(), "mock": MOCK_MODE}


@router.post("/cross")
def cross(body: CrossIn, user: dict = Depends(member)) -> dict:
    if len(body.model_dump_json()) > MAX_CROSS_JSON:
        raise HTTPException(status_code=413, detail="자료가 너무 커요. 사업·거래 수를 줄여 다시 시도해 주세요.")
    if _huge(body.model_dump()):
        raise HTTPException(status_code=422, detail="금액이 너무 커요. 표의 숫자를 확인해 주세요.")
    found = cross_check(body)
    db.record_findings("review-audit-cross", found)
    return {"findings": found}
