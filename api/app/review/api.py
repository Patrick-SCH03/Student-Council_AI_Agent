"""문서 검토 API (학교 계정 로그인 필요).

POST /api/review/extract?filename=…  본문 = 파일 바이트 → 예산 구조(확인용) + 원문 검사 결과
POST /api/review/check               확인·수정한 예산 구조 → 점검 사항 (계산, 즉시)
POST /api/review/notes               → 규정 메모 (LLM, 수 초)
POST /api/review/fix                 점검 사항 하나 → 고칠 구절·고쳐 쓴 글·할 일 (LLM, 누를 때만)

파일·결과는 저장하지 않는다. 지표에는 경로·시간·비용만 남긴다(파일 이름·내용은 남기지 않음).
예외: 계정이 '개선에 쓰도록 허락'(로그인 뒤 한 번 묻는 선택 동의)했으면 가명 처리한 본문·결과를 보관한다 (app/contrib.py).
옛 화면이 보내던 ?contribute=true는 무시한다 — 그 화면은 기본 체크였다(리뷰 12-03 M1).
"""

import asyncio
from weakref import WeakValueDictionary

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from app import contrib, db
from app.auth import current_user, origin_guard
from app.config import MOCK_MODE
from app.privacy import mask_text
from app.quota import llm_slots, metered
from app.review import service
from app.review.extract import MAX_BYTES, UnsupportedFile
from app.review.isolate import ParserCrash, TooHeavy
from app.review.models import BudgetDoc, Finding

TOO_BIG = "파일이 너무 커요. 15MB 이하로 올려 주세요."

router = APIRouter(prefix="/api/review", dependencies=[Depends(origin_guard)])  # 읽기 외 요청은 Origin 검사 (CSRF)

DAILY_LIMIT = 30  # 사용자당 하루 추출 횟수 (메모는 추출마다 한 번 + 다시 보기 여유로 두 배)
LIMIT_MESSAGE = "오늘 문서 검토 한도를 다 썼어요. 내일 다시 이용해 주세요."
FIX_LIMIT = 60  # 사용자당 하루 '고치는 방법' 횟수 (건당 약 $0.002)
FIX_LIMIT_MESSAGE = "오늘 '고치는 방법' 한도를 다 썼어요. 내일 다시 이용해 주세요."


# 한 사람은 한 번에 파일 하나씩 읽는다 — 무거운 파일을 여러 개 보내 파서 자리(2개)를 혼자 차지하지 못하게
_turns: WeakValueDictionary[int, asyncio.Lock] = WeakValueDictionary()


class ExtractOut(BaseModel):
    doc: BudgetDoc
    method: str
    kind: str
    pages: int
    text: str  # 마스킹한 원문 (메모 단계에 다시 보낸다 — 서버는 저장하지 않으므로)
    source: list[Finding]
    contribution_id: int | None = None  # 개선에 쓰도록 허락한 경우 — 확인 표에서 고친 값을 여기에 붙인다


def _file_name(raw: str | None, encoded: bool = True) -> str | None:
    """올린 파일 이름 정리. 헤더는 퍼센트 인코딩이라 풀고, 옛 쿼리(encoded=False)는 FastAPI가 이미 풀어 준 값이다."""
    if not raw:
        return None
    from urllib.parse import unquote

    # 줄바꿈·NUL 같은 제어 문자는 뺀다 — 이름은 프롬프트·개선용 자료에 실린다.
    # 공백류(NBSP·전각 공백)는 지우지 않고 보통 공백으로 — 낱말이 붙지 않게 (리뷰 12-21)
    text = unquote(raw) if encoded else raw
    name = "".join(ch if ch.isprintable() else " " if ch.isspace() else "" for ch in text)
    name = " ".join(name.split())
    if not name:
        return None  # 제어 문자뿐 — '파일 이름이 없어요'로
    if len(name) > 200:
        raise HTTPException(status_code=422, detail="파일 이름이 너무 길어요.")
    return name


@router.post("/extract", response_model=ExtractOut)
async def extract(
    request: Request,
    filename: str | None = Query(None, max_length=200),
    user: dict = Depends(current_user),
) -> ExtractOut:
    # 파일 이름(사람 이름이 들어 있을 수 있다)은 X-File-Name 헤더(퍼센트 인코딩)로 받는다 — URL은 접속 기록에 남는다(법률 검토 12-03)
    filename = _file_name(request.headers.get("x-file-name")) or _file_name(filename, encoded=False)
    if not filename:
        raise HTTPException(status_code=422, detail="파일 이름이 없어요.")
    if int(request.headers.get("content-length") or 0) > MAX_BYTES:
        raise HTTPException(status_code=413, detail=TOO_BIG)
    turn = _turns.setdefault(user["id"], asyncio.Lock())
    try:
        async with metered(user, "review-extract", DAILY_LIMIT, LIMIT_MESSAGE, free=(UnsupportedFile, ParserCrash, HTTPException)) as usage:
            data = await request.body()
            if len(data) > MAX_BYTES:
                raise HTTPException(status_code=413, detail=TOO_BIG)
            result = await service.extract(filename, data, usage, turn)  # LLM 자리는 추출 호출 구간에서만 잡는다
    except (UnsupportedFile, TooHeavy) as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    except ParserCrash as e:
        raise HTTPException(status_code=503, detail=str(e)) from e
    source = await asyncio.to_thread(service.source_findings, result.file)  # 긴 글 검사가 다른 요청을 막지 않게
    db.record_findings("review-extract", source)
    cid = None
    if user.get("contribute_consent"):  # 저장하는 순간 다시 확인한다(db.add_contribution)
        cid = await asyncio.to_thread(
            contrib.save, user["id"], "review", filename, result.file.text,
            {"kind": result.file.kind, "method": result.method, "doc": result.doc.model_dump(), "source": [f.model_dump() for f in source]},
        )
    return ExtractOut(
        doc=result.doc,
        method=result.method,
        kind=result.file.kind,
        pages=result.file.pages,
        text=mask_text(result.file.text),
        source=source,
        contribution_id=cid,
    )


class CheckIn(BaseModel):
    doc: BudgetDoc
    source: list[Finding] = Field(default_factory=list, max_length=200)
    contribution_id: int | None = None


MAX_DOC_JSON = 300_000  # 확인 표(BudgetDoc)·지적 목록의 JSON 길이 상한 — 화면이 보내는 값은 수 KB다
MAX_WON = 10**13  # 10조 원. 아주 긴 수는 나눗셈·자릿수 표시에서 오류를 낸다


def _huge(value) -> bool:
    if isinstance(value, dict):
        return any(map(_huge, value.values()))
    if isinstance(value, list):
        return any(map(_huge, value))
    return isinstance(value, int) and abs(value) > MAX_WON


def _bounded(*models) -> None:
    """화면이 다시 보내는 구조(표·지적)에 긴 글을 실어 정규식·프롬프트를 부풀리지 못하게 한다(보안 점검 2026-12-02)."""
    if sum(len(m.model_dump_json()) for m in models) > MAX_DOC_JSON:
        raise HTTPException(status_code=413, detail="표가 너무 커요. 줄 수를 줄여 다시 시도해 주세요.")
    if any(_huge(m.model_dump()) for m in models):
        raise HTTPException(status_code=422, detail="금액이 너무 커요. 표의 숫자를 확인해 주세요.")


@router.post("/check")
def check(body: CheckIn, user: dict = Depends(current_user)) -> dict:
    _bounded(body.doc, *body.source)
    findings = service.check(body.doc, body.source)
    # 화면이 되돌려 보낸 추출 지적(source)은 추출 때 이미 셌다 — 다시 점검한 표의 지적만 센다
    sent = {f.code for f in body.source}
    db.record_findings("review-check", [f for f in findings if f.code not in sent])
    if body.contribution_id:
        # 이용자가 확인·수정한 값이 추출의 정답이다 — 본인 자료에만 붙는다
        contrib.attach_correction(user["id"], body.contribution_id, {"doc": body.doc.model_dump(), "findings": [f.model_dump() for f in findings]})
    return {"findings": findings}


class NotesIn(BaseModel):
    doc: BudgetDoc
    text: str = Field(max_length=80_000)
    findings: list[Finding] = Field(default_factory=list, max_length=200)


@router.post("/notes")
async def notes(body: NotesIn, user: dict = Depends(current_user)) -> dict:
    _bounded(body.doc, *body.findings)
    try:
        async with metered(user, "review-notes", DAILY_LIMIT * 2, LIMIT_MESSAGE) as usage, llm_slots:
            found, _ = await service.notes(body.doc, body.text, body.findings, usage)
    except HTTPException:
        raise
    except Exception as e:  # noqa: BLE001 - 메모가 실패해도 계산 검사 결과는 화면에 남는다
        raise HTTPException(status_code=502, detail="규정 메모를 만들지 못했어요. 계산 검사 결과는 그대로 볼 수 있어요.") from e
    return {"notes": found, "mock": MOCK_MODE}


class FixIn(BaseModel):
    finding: Finding
    doc: BudgetDoc
    text: str = Field(max_length=80_000)
    others: list[Finding] = Field(default_factory=list, max_length=30)  # 같은 문서의 다른 점검 사항


@router.post("/fix")
async def fix(body: FixIn, user: dict = Depends(current_user)) -> dict:
    _bounded(body.doc, body.finding, *body.others)
    try:
        async with metered(user, "review-fix", FIX_LIMIT, FIX_LIMIT_MESSAGE) as usage, llm_slots:
            out, _ = await service.fix(body.finding, body.doc, body.text, usage, body.others)
    except HTTPException:
        raise
    except Exception as e:  # noqa: BLE001 - 점검 결과는 화면에 그대로 남는다
        raise HTTPException(status_code=503, detail="고치는 방법을 만들지 못했어요. 잠시 후 다시 시도해 주세요.") from e
    return {**out.model_dump(), "mock": MOCK_MODE}
