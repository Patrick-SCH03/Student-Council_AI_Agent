"""FastAPI 서버: 공개 API(헬스·SSE 채팅·피드백·방문 기록). 관리자 API는 app/admin.py."""

import asyncio
import contextlib
import hashlib
import hmac
import ipaddress
import json
import re
import secrets
import time
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, field_validator
from starlette.datastructures import MutableHeaders

from app import admin, auth, contrib, db, events, ledger, notice, pricing, ratelimit
from app.agents.graph import HISTORY_TURNS, graph
from app.agents.polish import StreamPolisher
from app.agents.schemas import overall_risk
from app.config import (
    ADMIN_TOKEN,
    APP_VERSION,
    CHAT_TIMEOUT_SECONDS,
    CLAUDE_MODEL,
    CORS_ORIGINS,
    DEFAULT_LIMITS,
    IP_HASH_SALT,
    MAX_INFLIGHT_TOTAL,
    MOCK_MODE,
    RETENTION_DAYS,
    EMBEDDING_MODEL,
    SIGNING_KEY_IS_PUBLIC,
    HANG_EXIT_SECONDS,
)
from app.privacy import StreamMasker, brief, hide_rrn, mask_obj, mask_text
from app.rag import store
from app.minutes import api as minutes_api
from app.plan import api as plan_api
from app.law import api as law_api
from app import usage
from app.auditkit import api as auditkit_api
from app.review import api as review_api
from app.review import service as review_service
from app import security
from app.security import is_admin_request

MAX_QUERY_LENGTH = 1000

async def _watchdog() -> None:
    """이벤트 루프가 HANG_EXIT_SECONDS 넘게 멈추면 프로세스를 끝낸다 → Railway가 컨테이너를 다시 띄운다.

    정규식처럼 GIL을 쥔 C 코드가 오래 돌면 스레드로 옮겨도 서버 전체가 멈추고, 파이썬 스레드로는 감시할 수 없다.
    faulthandler의 타이머는 GIL 없이 도는 C 스레드라 그 상황에서도 동작한다: 10초마다 타이머를 다시 맞추고,
    루프가 멈춰 다시 못 맞추면 타이머가 터져 스택을 로그에 찍고 종료한다. 몇 시간 멈출 일을 1~2분 재시작으로 바꾼다.
    알려진 폭증 패턴은 고쳤지만(privacy.tame) 새 패턴·파서 결함에 대한 마지막 방어다 (보안 점검 2026-12-02).
    """
    import faulthandler
    import sys

    try:
        while True:
            faulthandler.dump_traceback_later(HANG_EXIT_SECONDS, exit=True, file=sys.stderr)
            await asyncio.sleep(10)
    finally:
        faulthandler.cancel_dump_traceback_later()


async def _log_parser_check() -> None:
    from app.review import isolate

    print(await asyncio.to_thread(isolate.self_check), flush=True)


@asynccontextmanager
async def _lifespan(_app: FastAPI):
    # 문서 검토 스키마 예열(기동 때 + 6시간마다) — 기동(헬스체크)을 막지 않게 뒤에서 돈다
    warm = asyncio.create_task(review_service.keep_warm())
    check = asyncio.create_task(_log_parser_check()) if not MOCK_MODE else None
    # 운영에서만 멈춤 감시 (로컬·테스트는 디버거로 멈출 수 있어 끈다)
    watch = asyncio.create_task(_watchdog()) if HANG_EXIT_SECONDS > 0 and not MOCK_MODE else None
    yield
    warm.cancel()
    if check:
        check.cancel()
    if watch:
        watch.cancel()
        with contextlib.suppress(asyncio.CancelledError, Exception):  # 감시가 죽어 있었어도 종료는 그대로
            await watch


app = FastAPI(
    lifespan=_lifespan,
    title="학생회 규정 AI 어시스턴트 API",
    version=APP_VERSION,
    # 자동 문서는 관리자 API 표면을 그대로 드러내므로 목업(로컬)에서만 연다
    docs_url="/docs" if MOCK_MODE else None,
    redoc_url="/redoc" if MOCK_MODE else None,
    openapi_url="/openapi.json" if MOCK_MODE else None,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class _BodyTooLarge(BaseException):
    """상한을 넘은 본문. Exception이 아니라 앱의 500 처리기를 지나 아래 미들웨어까지 그대로 올라온다."""


def _body_limit(path: str, authorization: str | None = None) -> int:
    """경로별 요청 본문 상한(바이트). 파일을 받는 곳만 크게, 나머지 JSON은 1MB.

    색인 옮기기의 큰 상한은 관리자 토큰이 맞을 때만 준다 — FastAPI는 인증 의존성보다 본문 해석을 먼저 해서,
    경로만 보고 주면 계정 없는 사람이 401을 받기 전에 수백 MB를 메모리에 올릴 수 있다(보안 점검 2026-12-02).
    """
    if path.startswith(("/api/index/", "/api/documents")) and security._token_ok(authorization):
        return 128 * 1024 * 1024  # 관리자 토큰 전용 색인 옮기기 (2,000청크 × 1,536차원 ≈ 65MB)
    if path in ("/api/review/extract", "/api/audit-kit/read"):
        return 16 * 1024 * 1024  # 문서 15MB + 여유
    if path == "/api/audit-kit/receipt":
        return 6 * 1024 * 1024  # 영수증 사진 5MB + 여유
    if path == "/api/settings/notice/draft":
        return 6 * 1024 * 1024
    return 1024 * 1024


class _BodyLimit:
    """요청 본문이 상한을 넘으면 413. 선언된 길이로 먼저 거르고, 청크 전송은 받은 만큼 세어 끊는다(전부 메모리에 올리기 전에)."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        headers = dict(scope.get("headers") or [])
        limit = _body_limit(scope.get("path", ""), headers.get(b"authorization", b"").decode("latin-1") or None)
        declared = headers.get(b"content-length", b"")
        if declared.isdigit() and int(declared) > limit:
            return await self._reject(send)
        seen = 0
        started = False

        async def counted():
            nonlocal seen
            message = await receive()
            if message["type"] == "http.request":
                seen += len(message.get("body", b""))
                if seen > limit:
                    raise _BodyTooLarge()
            return message

        async def tracked(message):
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, counted, tracked)
        except _BodyTooLarge:
            if not started:
                await self._reject(send)

    @staticmethod
    async def _reject(send):
        body = json.dumps({"detail": "요청이 너무 커요."}, ensure_ascii=False).encode()
        await send({"type": "http.response.start", "status": 413,
                    "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())]})
        await send({"type": "http.response.body", "body": body})


class _SecurityHeaders:
    """모든 응답에 기본 보안 헤더를 붙인다.

    순수 ASGI로 구현해 SSE 스트리밍 응답을 버퍼링하지 않는다.
    """

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)

        async def send_with_headers(message):
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers.setdefault("X-Content-Type-Options", "nosniff")
                headers.setdefault("X-Frame-Options", "DENY")
                headers.setdefault("Referrer-Policy", "no-referrer")
                headers.setdefault("Cache-Control", "no-store")
                # API는 JSON·SSE만 낸다 — 문서로 열려도 아무것도 불러오거나 실행하지 않게 (목업의 /docs만 예외)
                if not scope.get("path", "").startswith(("/docs", "/redoc", "/openapi")):
                    headers.setdefault("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
                headers.setdefault("Strict-Transport-Security", "max-age=63072000; includeSubDomains")
                headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
                headers.setdefault("Cross-Origin-Resource-Policy", "same-site")
            await send(message)

        await self.app(scope, receive, send_with_headers)


app.add_middleware(_SecurityHeaders)
app.add_middleware(_BodyLimit)  # 가장 바깥 — 큰 본문은 앱이 읽기 전에 끊는다
app.include_router(admin.router)
app.include_router(auth.router)
app.include_router(review_api.router)
app.include_router(auditkit_api.router)
app.include_router(plan_api.router)
app.include_router(law_api.router)
app.include_router(minutes_api.router)
app.include_router(ledger.router)
app.include_router(contrib.router)
app.include_router(usage.router)


class HistoryItem(BaseModel):
    question: str = Field(max_length=MAX_QUERY_LENGTH)
    answer: str = Field(max_length=4000)


class ChatRequest(BaseModel):
    query: str = Field(min_length=1, max_length=MAX_QUERY_LENGTH)
    # 후속 질문 맥락 유지용 이전 대화 (그래프가 최근 HISTORY_TURNS턴만 쓴다)
    history: list[HistoryItem] = Field(default_factory=list, max_length=10)
    # 사용자별 일일 한도 계산용 익명 식별자 (브라우저 localStorage)
    visitor_id: str | None = Field(default=None, max_length=64)

    @field_validator("query")
    @classmethod
    def _strip_query(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("질문을 입력해 주세요.")
        return value


# 서명 키가 공개 상수면 토큰을 누구나 계산할 수 있다 — 그때는 피드백을 받지 않는다
FEEDBACK_ENABLED = not SIGNING_KEY_IS_PUBLIC


def _feedback_token(analysis_id: int) -> str:
    """답변을 실제로 받은 쪽만 평가할 수 있게 하는 서명.

    analysis_id는 순번이라 누구나 추측할 수 있다. 서명 없이 받으면 아직 평가가
    없는 답변을 남이 먼저 차지할 수 있다 (선점). 결과 이벤트와 함께 내려준다.
    """
    msg = f"feedback:{analysis_id}".encode()
    return hmac.new(IP_HASH_SALT.encode(), msg, hashlib.sha256).hexdigest()[:32]


def _stage_timings(start: float, marks: dict[str, float]) -> dict:
    """노드 완료 시각으로 단계별 소요 시간(초)을 계산한다.

    규정 검토·감사 분석은 동시에 돌므로 각자 검색 완료 시점부터 잰다. 종합 조정은 두 분석이
    모두 끝난 시점부터 첫 글자(ttft)와 끝까지를 잰다.
    """
    t: dict = {}

    def gap(end: str, begin: float | None) -> None:
        if end in marks and begin is not None:
            t[end] = round(marks[end] - begin, 2)

    gap("router", start)
    gap("retrieve", marks.get("router"))
    gap("reviewer", marks.get("retrieve"))
    gap("auditor", marks.get("retrieve"))
    agents_done = max((marks[k] for k in ("reviewer", "auditor") if k in marks), default=None)
    if "coordinator_first_token" in marks and agents_done is not None:
        t["coordinator_ttft"] = round(marks["coordinator_first_token"] - agents_done, 2)
    gap("coordinator", agents_done)
    return t


def _sse(payload: dict) -> str:
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"


@app.get("/api/health")
def health():
    return {
        "status": "ok",
        "version": APP_VERSION,
        "mock_mode": MOCK_MODE,
        "admin_protected": bool(ADMIN_TOKEN),
        # 질문 분류·분석·종합·OCR을 돌리는 모델과 검색 임베딩 모델
        "model": CLAUDE_MODEL,
        "embedding_model": EMBEDDING_MODEL,
        "indexed_chunks": store.chunk_count(),
        # 최근 질문이 잇달아 실패하는 중인가 — 바깥의 상태 확인(.github/workflows/uptime.yml)이 본다
        "degraded": _degraded(),
    }


def _degraded() -> bool:
    """기록을 못 읽어도 상태 확인 자체는 살아 있어야 한다(배포 헬스체크가 이 주소를 본다)."""
    try:
        return db.chat_trouble()
    except Exception as e:  # noqa: BLE001
        print(f"장애 신호 계산 실패: {type(e).__name__}", flush=True)
        return True


@app.get("/api/events")
def get_events():
    """홈의 다가오는 일정 (공개). 오늘(한국) 이후만, 가까운 순."""
    return {"events": events.upcoming()}


@app.get("/api/notice")
def get_notice():
    """화면 위 공지 (공개). 없거나 끝났으면 null."""
    return {"notice": notice.current()}

# ---------------------------------------------------------------- chat (SSE)

_FOLLOWUPS_RE = re.compile(r"<followups>(.*?)</followups>", re.DOTALL)


# 모델이 <followups> 블록 대신(또는 블록 앞에) '### 후속 질문'·'후속 질문:' 머리를 쓰기도 한다 — 운영 답변 28건 중 3건
# (2026-12-08~10)이 본문 끝에 그 섹션이나 빈 '후속 질문:' 줄을 남겼다. 답 맨 끝의 그 머리와 목록만 떼어 낸다.
# 반복 한 번마다 줄바꿈을 하나씩 먹는다 — 빈 일치가 되풀이되는 꼴(백트래킹 폭주)을 두지 않는다
_FOLLOWUPS_TAIL_RE = re.compile(
    # '후속 질문은 다음과 같습니다:'처럼 머리에 짧은 서술이 붙기도 한다
    r"\n[ \t]{0,3}(?:#{1,4}[ \t]{0,3})?\*{0,2}후속[ \t]?질문(?:[ \t]?제안)?"
    r"(?:[^\n?:]{0,20}(?:같습니다|드립니다|입니다|합니다)\.?)?[ \t]{0,3}:?\*{0,2}[ \t]{0,3}:?[ \t]{0,3}\n"
    r"((?:[ \t]*(?:[-*]|\d{1,2}[.)])[^\n]*\n|[ \t]*\n)*)\Z"
)
# 재실행(2026-12-11)에서 답 끝에 '후속 질문을 확인해 주세요.' 한 줄만 남긴 경우 — 화면엔 칩이 따로 있어 빈말이다
# 2026-12-12에는 '후속 질문 3개를 아래에 붙입니다.'가 남았다 — 답 맨 끝의 짧은 한 줄이 '후속 질문'으로 시작하거나
# 후속 질문을 붙인다·제안한다는 빈말이면 지운다. 목록 항목('3. 감사특별위원회의 후속 질문에는 48시간 안에 …')과
# 물음표가 든 줄은 본문일 수 있어 두고, 길이 상한으로 긴 본문 문장은 건드리지 않는다
_FOLLOWUPS_FILLER_RE = re.compile(
    r"\n[ \t]{0,3}(?![-*]|\d{1,2}[.)])"
    r"(?:(?:아래[ \t]?)?후속[ \t]?질문[^\n?]{0,12}"
    r"|[^\n?]{0,20}후속[ \t]?질문[^\n?]{0,25}(?:붙|제안|드립|드리|다음과 같|아래|참고|확인)[^\n?]{0,20})\n?\Z"
)
# 머리말도 없이 물음표로 끝나는 글머리 목록만 답 끝에 붙은 경우(2026-12-23). '영수증이 있나요?' 같은 점검 목록·되묻기는
# 본문이므로, 더 물어보라고 권하는 말이 든 목록만 떼고 머리글(제목·굵은 줄·'…:'·안내 문장) 아래의 목록은 둔다
_QUESTION_TAIL_RE = re.compile(r"(?<=\n)[ \t]{0,3}\n((?:[-*][ \t](?!\[)[^\n]{1,200}\?[ \t]{0,3}\n){2,3})\Z")
_OFFER = re.compile(r"궁금하(?:신가요|세요|십니까)|(?:알려|설명해)\s?(?:주실|줄)\s?수\s?있")
_LIST_LEAD = re.compile(r"^#|^\*\*.*\*\*$|[:：]\*{0,2}$|^(?![-*]\s|\d{1,2}[.)]).*(?:다음|아래|확인|점검|체크|알려\s?주시면)")
_TAIL_ITEM = re.compile(r"[ \t]*(?:[-*]|\d{1,2}[.)])[ \t]*(.*)")


def _extract_followups(markdown: str) -> tuple[str, list[str]]:
    """조정 에이전트 출력에서 후속 질문 블록을 분리한다."""
    match = _FOLLOWUPS_RE.search(markdown)
    lines = match.group(1).splitlines() if match else []
    followups = [ln.strip().lstrip("-").strip() for ln in lines if ln.strip().startswith("-")]
    cleaned = _FOLLOWUPS_RE.sub("", markdown).rstrip() + "\n"
    if tail := _FOLLOWUPS_TAIL_RE.search(cleaned):
        items = (_TAIL_ITEM.match(ln) for ln in tail.group(1).splitlines())
        followups = followups or [m.group(1).strip() for m in items if m]
        cleaned = cleaned[: tail.start()]
    elif filler := _FOLLOWUPS_FILLER_RE.search(cleaned):
        cleaned = cleaned[: filler.start()]
    elif questions := _QUESTION_TAIL_RE.search(cleaned):
        before = cleaned[: questions.start()].rstrip()
        last = before.rsplit("\n", 1)[-1].strip()
        if last and _OFFER.search(questions.group(1)) and not _LIST_LEAD.search(last):
            followups = followups or [ln[1:].strip() for ln in questions.group(1).splitlines()]
            cleaned = before
    return cleaned.rstrip(), [f for f in followups if f][:3]


_STAGE_LABELS = {
    "regulation": "관련 규정과 감사 기록을 분석하고 있어요",
    "general": "답변을 준비하고 있어요",
}


def _client_ip_hash(http_request: Request) -> str | None:
    """클라이언트 IP의 솔트 해시. 원문 IP는 저장하지 않는다.

    X-Forwarded-For는 "클라이언트, 프록시1, 프록시2" 순으로 쌓이고 각 프록시가
    뒤에 덧붙인다. 따라서 왼쪽 항목은 클라이언트가 위조해 보낼 수 있다.
    (X-Forwarded-For: 1.2.3.4 를 보내면 프록시가 뒤에 실제 IP를 붙여
    "1.2.3.4, 실제IP"가 되므로, 첫 항목을 믿으면 상한을 그냥 빠져나간다.)

    신뢰할 수 있는 값은 우리 앞단 프록시가 마지막에 붙인 오른쪽 끝 항목이다.
    """
    parts = [p.strip() for p in http_request.headers.get("x-forwarded-for", "").split(",")]
    ip = next((p for p in reversed(parts) if p), "")
    if not ip and http_request.client:
        ip = http_request.client.host
    if not ip:
        return None
    return hashlib.sha256(f"{IP_HASH_SALT}:{_ip_key(ip)}".encode()).hexdigest()[:32]


def _ip_key(ip: str) -> str:
    """한도를 셀 주소 단위. IPv6는 가입자 한 명이 보통 /64 하나를 통째로 받아 주소를 마음대로 바꿀 수 있으니
    /64로 묶고, IPv4를 담은 IPv6(::ffff:1.2.3.4)는 IPv4로 본다. 주소 꼴이 아니면 원문 그대로."""
    try:
        addr = ipaddress.ip_address(ip.strip("[]"))
    except ValueError:
        return ip
    if isinstance(addr, ipaddress.IPv6Address):
        if addr.ipv4_mapped:
            return str(addr.ipv4_mapped)
        return str(ipaddress.ip_network(f"{addr}/64", strict=False))
    return str(addr)


# 진행 중인 요청 수 (키: "total" / "u:<visitor>" / "ip:<hash>").
# 한도는 완료된 요청(지표)만 세므로, 응답이 끝나기 전에 몰려오는 요청은 전부
# 통과했다 — 진행 중인 것까지 더해서 검사하고, 동시 실행 상한도 둔다.
_inflight: dict[str, int] = {}


def _inflight_add(keys: list[str], delta: int) -> None:
    for key in keys:
        value = _inflight.get(key, 0) + delta
        if value > 0:
            _inflight[key] = value
        else:
            _inflight.pop(key, None)


def _enforce_daily_limit(visitor_id: str | None, ip_hash: str | None = None) -> None:
    """일일 질의 상한 확인. 초과 시 429로 차단한다 (0 = 무제한)."""
    if _inflight.get("total", 0) >= MAX_INFLIGHT_TOTAL:
        raise HTTPException(
            status_code=429, detail="지금 요청이 몰려 있어요. 잠시 후 다시 시도해 주세요."
        )

    limits = db.get_settings(DEFAULT_LIMITS)

    per_user = limits["daily_limit_per_user"]
    used_by_user = db.count_today(visitor_id) + _inflight.get(f"u:{visitor_id}", 0)
    if per_user > 0 and visitor_id and used_by_user >= per_user:
        raise HTTPException(
            status_code=429,
            detail=f"오늘 질문할 수 있는 횟수({per_user}회)를 모두 썼어요. 내일 다시 이용해 주세요.",
        )

    # visitor_id는 브라우저 저장소를 비우면 초기화되므로 IP 기준으로 한 번 더 막는다
    per_ip = limits["daily_limit_per_ip"]
    used_by_ip = (db.count_today_by_ip(ip_hash) if ip_hash else 0) + _inflight.get(f"ip:{ip_hash}", 0)
    if per_ip > 0 and ip_hash and used_by_ip >= per_ip:
        raise HTTPException(
            status_code=429,
            detail="같은 네트워크에서 오늘 이용할 수 있는 횟수를 모두 썼어요. 내일 다시 이용해 주세요.",
        )

    total = limits["daily_limit_total"]
    if total > 0 and db.count_today() + _inflight.get("total", 0) >= total:
        raise HTTPException(
            status_code=429,
            detail="오늘 전체 이용 한도에 도달했어요. 내일 다시 이용해 주세요.",
        )


def public_origin(request: Request) -> None:
    """로그인 없는 공개 POST(질문·피드백·방문 기록)도 브라우저가 보낸 것이면 우리 화면에서 온 것만 받는다.

    다른 사이트가 방문자 브라우저로 질문을 대신 보내 하루 전체 한도를 태우는 것을 막는다(보안 점검 2026-12-02).
    Origin이 없는 요청(평가 스크립트·curl)은 그대로 받는다 — 브라우저의 교차 출처 POST에는 Origin이 항상 붙는다.
    """
    origin = request.headers.get("origin")
    if origin and origin not in CORS_ORIGINS:
        raise HTTPException(status_code=403, detail="허용되지 않은 요청이에요.")


@app.post("/api/chat", dependencies=[Depends(public_origin)])
async def chat(
    request: ChatRequest,
    http_request: Request,
    authorization: str | None = Header(default=None),
):
    query = hide_rrn(request.query.strip())  # 주민등록번호는 분류·검색·답변 어느 단계에도 보내지 않는다
    # 이력의 질문은 화면이 보낸 원문이다 — 띄어 쓴 주민번호도 질문과 똑같이 가린다(재작성이 사실관계를 옮겨 적는다)
    history = [
        {"question": hide_rrn(h.question), "answer": hide_rrn(h.answer)}
        for h in request.history[-HISTORY_TURNS:]
    ]
    visitor_id = request.visitor_id
    ip_hash = _client_ip_hash(http_request)
    is_admin = is_admin_request(authorization)
    if not is_admin:
        _enforce_daily_limit(visitor_id, ip_hash)

    # 후속 질문이 아닌 단독 질문만 캐시 대상 (맥락에 따라 답이 달라지므로)
    # 마스킹 대상(실명·전화·계좌·이메일)이 든 질의는 캐시하지 않는다 — 캐시 키가 곧
    # 질의 원문이라 그대로 저장된다. 실명만 검사하면 연락처가 든 질의가 새어 나간다.
    cache_key = db.normalize_query(query) if not history and mask_text(query) == query else None
    if cache_key:
        limits = db.get_settings(DEFAULT_LIMITS)
        cached = db.get_cached_answer(cache_key, limits["cache_ttl_hours"])
        if cached:

            async def cached_stream():
                yield _sse({"type": "stage", "label": "같은 질문의 답변을 불러오고 있어요"})
                db.record_metric(
                    route=cached.get("route"),
                    risk_level=cached.get("risk_level"),
                    status="cached",
                    elapsed=0.0,
                    input_tokens=0,
                    output_tokens=0,
                    cost_usd=0.0,  # LLM 미호출 — 비용 기록이 없는 옛 행과 구분한다
                    query_preview=query,
                    analysis_id=cached.get("analysis_id"),
                    visitor_id=visitor_id,
                    ip_hash=ip_hash,
                    is_admin=is_admin,
                )
                payload = {"type": "result", **mask_obj(cached), "cached": True}
                if cached.get("analysis_id") and FEEDBACK_ENABLED:
                    payload["feedback_token"] = _feedback_token(cached["analysis_id"])
                yield _sse(payload)

            return StreamingResponse(
                cached_stream(),
                media_type="text/event-stream",
                headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
            )

    inflight_keys = ["total"] + [
        key
        for key in (f"u:{visitor_id}" if visitor_id else "", f"ip:{ip_hash}" if ip_hash else "")
        if key
    ]
    _inflight_add(inflight_keys, +1)
    cache_generation = db.cache_generation()

    async def event_stream():
        start = time.time()
        merged: dict = {"citations": []}
        # 프롬프트의 실명 금지 규칙은 확률적이다. 나가는 모든 텍스트를 코드가 한 번 더 지운다.
        masker = StreamMasker()
        polisher = StreamPolisher()  # 스트림 중에도 명령형이 보이지 않게 (끝나면 polish한 final_markdown으로 바뀐다)
        recorded = False  # 정상·오류 경로에서 지표를 남겼는지
        marks: dict[str, float] = {}  # 노드별 완료 시각 (단계별 소요 시간 계산용)

        def _timings() -> dict:
            return _stage_timings(start, marks)

        # 각 Claude 호출이 custom 스트림으로 흘린 사용량을 모은다 (요청 비용·토큰 집계)
        claude_usage = {"input_tokens": 0, "output_tokens": 0, "cost_usd": 0.0}
        fallbacks: list[str] = []  # 낮춘 경로로 이어간 단계 (검색 키워드만·분류 실패)

        def _fallback() -> str | None:
            return ",".join(dict.fromkeys(fallbacks)) or None

        def _token_totals() -> tuple[int, int]:
            return claude_usage["input_tokens"], claude_usage["output_tokens"]

        def _request_cost() -> float:
            return claude_usage["cost_usd"]

        try:
            yield _sse({"type": "stage", "label": "질문을 살펴보고 있어요"})

            # 전체 시간 상한: 단계마다 재시도가 겹치면 한 요청이 몇 분씩 동시 실행 칸을 잡는다(평균 11초).
            # 다음 이벤트를 기다리는 구간에만 건다 — yield(느린 클라이언트로 보내기)에 걸리면 취소가 서버 쪽 send로
            # 떨어져 오류 이벤트·지표가 어긋난다 (리뷰 12-21). Python 3.12의 wait_for는 새 태스크를 만들지 않아
            # LangGraph custom 스트림의 컨텍스트가 유지된다 — 3.11 이하로 내리면 이 부분을 다시 본다
            deadline = time.monotonic() + CHAT_TIMEOUT_SECONDS
            stream = graph.astream(
                {"query": query, "history": history, "citations": []},
                stream_mode=["updates", "custom"],
            )
            try:
                while True:
                    try:
                        mode, payload = await asyncio.wait_for(anext(stream), max(0.0, deadline - time.monotonic()))
                    except StopAsyncIteration:
                        break
                    if mode == "custom":
                        # Claude 단계가 직접 흘리는 토큰·사용량
                        if isinstance(payload, dict):
                            if text := payload.get("token"):
                                marks.setdefault("coordinator_first_token", time.time())
                                if visible := polisher.feed(masker.feed(text)):
                                    yield _sse({"type": "token", "content": visible})
                            if usage := payload.get("usage"):
                                in_tok = int(usage.get("input_tokens", 0))
                                out_tok = int(usage.get("output_tokens", 0))
                                claude_usage["input_tokens"] += in_tok
                                claude_usage["output_tokens"] += out_tok
                                claude_usage["cost_usd"] += pricing.cost_usd(
                                    usage.get("model") or CLAUDE_MODEL, in_tok, out_tok,
                                    int(usage.get("cached_tokens", 0)),
                                )
                            if stage := payload.get("fallback"):
                                fallbacks.append(str(stage))
                        continue

                    # mode == "updates": {node_name: state_delta}
                    for node, delta in payload.items():
                        marks[node] = time.time()
                        if not isinstance(delta, dict):
                            continue
                        for key, value in delta.items():
                            if key == "citations":
                                merged["citations"].extend(value or [])
                            else:
                                merged[key] = value

                        if node == "router":
                            route = delta.get("route", "regulation")
                            yield _sse({
                                "type": "stage",
                                "label": _STAGE_LABELS.get(route, _STAGE_LABELS["regulation"]),
                                "route": route,
                            })
                        elif node in ("reviewer", "auditor"):
                            # 완료된 에이전트의 분석 내용을 즉시 전달해 부분 렌더링 지원
                            agent_result = delta.get(node)
                            yield _sse({
                                "type": "agent_done",
                                "agent": node,
                                "data": mask_obj(agent_result.model_dump()) if agent_result else None,
                            })
                            if merged.get("reviewer") is not None and merged.get("auditor") is not None:
                                yield _sse({"type": "stage", "label": "분석 결과를 종합하고 있어요"})
            finally:
                with contextlib.suppress(Exception):  # 시간 초과·끊김 뒤 그래프 쪽 정리 (이미 끝났으면 아무 일 없음)
                    await stream.aclose()

            reviewer = merged.get("reviewer")
            auditor = merged.get("auditor")
            risk = overall_risk(reviewer, auditor).value if (reviewer or auditor) else None

            # 인용 중복 제거 (문서명+내용 기준)
            seen, citations = set(), []
            for c in merged["citations"]:
                key = (c.source_file, c.snippet)
                if key not in seen:
                    seen.add(key)
                    citations.append({"source_file": c.source_file, "snippet": c.snippet})

            final_markdown, followups = _extract_followups(merged.get("final_markdown", ""))
            if tail := polisher.feed(masker.flush()) + polisher.flush():
                yield _sse({"type": "token", "content": tail})

            result = {
                "query": query,
                "route": merged.get("route", ""),
                "risk_level": risk,
                "final_markdown": final_markdown,
                "followups": followups,
                "reviewer": reviewer.model_dump() if reviewer else None,
                "auditor": auditor.model_dump() if auditor else None,
                "citations": citations,
                "elapsed": round(time.time() - start, 2),
            }
            result = mask_obj(result)
            analysis_id = db.add_analysis(query, risk, result)
            in_tok, out_tok = _token_totals()
            partial = bool(merged.get("partial"))
            db.record_metric(
                route=merged.get("route"),
                risk_level=risk,
                # 잘린 답은 정상과 구분해 남긴다 (대시보드 오류 집계에 잡혀 절단 빈도가 보인다)
                status="partial" if partial else "ok",
                elapsed=result["elapsed"],
                input_tokens=in_tok,
                output_tokens=out_tok,
                query_preview=query,
                analysis_id=analysis_id,
                visitor_id=visitor_id,
                ip_hash=ip_hash,
                is_admin=is_admin,
                stage_timings=_timings(),
                cost_usd=_request_cost(),
                fallback=_fallback(),
            )
            recorded = True
            # 잘린 답을 캐시하면 같은 질문을 한 모든 사용자에게 하루 동안 잘린 답이 나간다
            if cache_key and not partial:
                db.save_cached_answer(cache_key, analysis_id, result, cache_generation)
            # analysis_id는 저장 후에야 정해지므로 응답에만 덧붙인다 (피드백 전송용)
            yield _sse({
                "type": "result",
                **result,
                "analysis_id": analysis_id,
                "feedback_token": _feedback_token(analysis_id) if FEEDBACK_ENABLED else None,
            })

        except Exception as e:  # noqa: BLE001 - 스트림 내 오류는 이벤트로 전달
            in_tok, out_tok = _token_totals()
            db.record_metric(
                route=merged.get("route"),
                risk_level=None,
                status="error",
                elapsed=round(time.time() - start, 2),
                input_tokens=in_tok,
                output_tokens=out_tok,
                query_preview=query,
                visitor_id=visitor_id,
                ip_hash=ip_hash,
                is_admin=is_admin,
                error=brief(e),
                stage_timings=_timings(),
                cost_usd=_request_cost(),
                fallback=_fallback(),
            )
            recorded = True
            # 예외 원문(LLM 출력 조각·내부 경로가 섞일 수 있음)은 지표에만 남기고 사용자에겐 일반 문구
            message = (
                "답변이 너무 오래 걸려 멈췄어요. 잠시 후 다시 시도해 주세요."
                if isinstance(e, TimeoutError)
                else "분석 중 오류가 생겼어요. 잠시 후 다시 시도해 주세요."
            )
            yield _sse({"type": "error", "message": message})
        finally:
            _inflight_add(inflight_keys, -1)
            if not recorded:
                # 클라이언트가 끊어 스트림이 중간에 닫혔다. LLM 비용은 이미 발생했으므로
                # 기록해야 '완료 건수'로 세는 일일 한도를 끊기로 우회할 수 없다.
                in_tok, out_tok = _token_totals()
                db.record_metric(
                    route=merged.get("route"),
                    risk_level=None,
                    status="cancelled",
                    stage_timings=_timings(),
                    cost_usd=_request_cost(),
                    fallback=_fallback(),
                    elapsed=round(time.time() - start, 2),
                    input_tokens=in_tok,
                    output_tokens=out_tok,
                    query_preview=query,
                    visitor_id=visitor_id,
                    ip_hash=ip_hash,
                    is_admin=is_admin,
                    error="client disconnected",
                )

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


class FeedbackRequest(BaseModel):
    analysis_id: int = Field(ge=1)
    helpful: bool
    visitor_id: str | None = Field(default=None, max_length=64)
    # 결과 이벤트로 받은 서명 — 답변을 받은 사람만 평가할 수 있다
    token: str = Field(min_length=16, max_length=64)


@app.post("/api/feedback", dependencies=[Depends(public_origin)])
def submit_feedback(request: FeedbackRequest, http_request: Request):
    """답변 만족도 수집 (공개 — 사용자가 누르는 버튼)."""
    if not ratelimit.allow("feedback", _client_ip_hash(http_request), per_minute=20, per_day=300):
        raise HTTPException(status_code=429, detail="잠시 후 다시 시도해 주세요.")
    if not FEEDBACK_ENABLED:
        raise HTTPException(status_code=503, detail="서명 키가 설정되지 않아 피드백을 받지 않아요.")
    expected = _feedback_token(request.analysis_id)
    if not secrets.compare_digest(request.token.encode(), expected.encode()):
        raise HTTPException(status_code=403, detail="이 답변을 평가할 수 없어요.")
    if not db.get_analysis(request.analysis_id):
        raise HTTPException(status_code=404, detail="분석 기록을 찾을 수 없어요.")
    db.add_feedback(request.analysis_id, request.helpful, request.visitor_id)
    return {"ok": True}


class TrackRequest(BaseModel):
    visitor_id: str = Field(min_length=8, max_length=64)


@app.post("/api/track", dependencies=[Depends(public_origin)])
def track_visit(request: TrackRequest, http_request: Request):
    # 화면은 하루 한 번 보낸다 — 같은 네트워크(학교·기숙사 NAT)를 감안해도 넉넉한 상한.
    # 넘으면 조용히 받기만 한다(방문 집계가 덜 셀 뿐 화면엔 영향 없음)
    if ratelimit.allow("track", _client_ip_hash(http_request), per_minute=30, per_day=500):
        db.add_visit(request.visitor_id)
    return {"ok": True}


# 보존 기간이 지난 기록은 기동 시 정리한다 (지표·방문·분석·오래된 답변 캐시)
db.purge_old(RETENTION_DAYS)
# 원문 마스킹 이전에 쌓인 행을 소급해 지운다 (멱등 — 바뀔 행이 없으면 0건)
db.mask_stored_text()
# 만료·폐기된 로그인 세션 정리 (멱등)
db.purge_sessions(RETENTION_DAYS)
# 지금 쓰지 않는 임베딩 모델의 옛 색인을 지운다 (멱등)
try:
    if dropped := store.drop_stale_collections():
        print(f"옛 색인 컬렉션 삭제: {dropped}")
except Exception as e:  # noqa: BLE001 - 정리 실패가 기동(헬스체크)을 막으면 크래시 루프가 된다
    print(f"옛 색인 컬렉션 정리 실패, 건너뜀: {brief(e)}")
