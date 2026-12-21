"""로그인 업무 도구(문서 검토·기획 도우미)의 유료 호출 한도와 지표.

지표 route는 'review-'로 시작한다 — db의 규정 질문 한도 집계(_NOT_REVIEW)가 이 접두어로 업무 도구 호출을 뺀다.
"""

import asyncio
import time
from collections import Counter
from contextlib import asynccontextmanager, contextmanager

from fastapi import HTTPException

from app.config import TOOL_DAILY_USD
from app.privacy import brief
from app import db
from app.review.service import Usage

llm_slots = asyncio.Semaphore(3)  # 업무 도구 LLM 동시 실행 상한 (규정 질문 한도와 별도)
# 끝나지 않은 요청 수 — 지표는 끝난 요청만 세므로, 동시에 여러 번 보내 한도를 넘는 것을 막는다
_inflight: Counter = Counter()


_budget_cache: list = [0.0, 0.0]  # [확인한 시각, 그때의 오늘 비용]


def over_daily_budget(now: float | None = None) -> bool:
    """업무 도구 전체(모든 계정 합) 오늘 비용이 TOOL_DAILY_USD를 넘었는가 (0이면 끔).

    계정별 횟수 한도만으로는 계정을 여럿 쓰거나 한 건이 비싸지는 경우를 못 막는다 — 서비스 단위 마지막 안전망.
    매 요청 합계를 내지 않게 30초 동안은 지난 값을 쓴다(그사이 넘는 몇 건은 허용).
    """
    if TOOL_DAILY_USD <= 0:
        return False
    now = time.monotonic() if now is None else now
    if now - _budget_cache[0] > 30 or _budget_cache[0] == 0.0:
        was_over = _budget_cache[1] >= TOOL_DAILY_USD
        _budget_cache[0], _budget_cache[1] = now, db.tool_cost_today()
        if _budget_cache[1] >= TOOL_DAILY_USD and not was_over:  # 넘은 순간 한 번 — Railway 로그로 알 수 있게
            print(f"업무 도구 하루 비용 상한 도달: ${_budget_cache[1]:.4f} ≥ ${TOOL_DAILY_USD} — 한국 자정까지 유료 호출을 멈춘다")
    return _budget_cache[1] >= TOOL_DAILY_USD


def user_key(user: dict) -> str:
    return f"user:{user['id']}"


def _who(user: dict) -> str:
    """진행 중 요청을 세는 열쇠 — 계정 번호 대신 Google 계정. 지우고 다시 가입해도 이어진다 (리뷰 12-03 M3)."""
    return user.get("google_sub") or f"id:{user['id']}"


@contextmanager
def reserve(user: dict, route: str, limit: int, message: str = "오늘 사용 한도를 다 썼어요. 내일 다시 이용해 주세요.",
            paid: bool = True):
    """유료 호출마다 사용자별 하루 한도를 건다. 진행 중 요청도 함께 센다. 관리자는 점검용으로 뺀다.

    확인과 예약 사이에 await가 없어(이벤트 루프 한 번에 실행) 동시 요청이 같은 자리를 차지하지 못한다.
    paid=False(LLM을 부르지 않는 규칙 점검)는 하루 전체 비용 상한에 걸리지 않는다 — 비용이 없는 일까지 멈추지 않게.
    """
    key = (_who(user), route)
    if user["role"] != "admin" and db.count_review_today(user_key(user), route) + _inflight[key] >= limit:
        raise HTTPException(status_code=429, detail=message)
    if paid and user["role"] != "admin" and over_daily_budget():
        raise HTTPException(status_code=429, detail="오늘 업무 도구 전체 사용량이 많아 잠시 멈췄어요. 내일 다시 이용해 주세요.")
    _inflight[key] += 1
    try:
        yield
    finally:
        _inflight[key] -= 1
        if _inflight[key] <= 0:
            del _inflight[key]


@asynccontextmanager
async def metered(user: dict, route: str, limit: int, message: str, free: tuple[type[BaseException], ...] = (),
                  paid: bool = True):
    """유료 업무 도구 호출 한 번: 하루 한도 예약 → 끝나면 성공·실패 모두 지표에 남긴다. LLM 자리(llm_slots)는 호출 쪽이 잡는다.

    넘겨준 Usage에 서비스가 사용량을 채운다 — 실패해도 그때까지 쓴 비용이 기록되어 한도에서 빠지지 않는다.
    free에 든 오류(예: 지원하지 않는 파일·너무 큰 파일)는 유료 호출 전에 난 것이라 기록하지 않는다.
    """
    with reserve(user, route, limit, message, paid=paid):
        started = time.monotonic()
        usage = Usage()
        error = None
        try:
            yield usage
        except free:
            started = None
            raise
        except Exception as e:
            error = brief(e)
            raise
        finally:
            if started is not None:
                record(route, user, started, usage, error)


def record(route: str, user: dict, started: float, usage: Usage, error: str | None = None) -> None:
    """지표에는 경로·시간·비용만 남긴다 (입력 내용은 남기지 않음)."""
    db.record_metric(
        route=route, risk_level=None, status="error" if error else "ok", elapsed=time.monotonic() - started,
        input_tokens=usage.input_tokens, output_tokens=usage.output_tokens, query_preview="",
        visitor_id=db.metric_key(user.get("google_sub"), user["id"]), is_admin=user["role"] == "admin", error=error,
        cost_usd=round(usage.cost_usd, 6),
    )
