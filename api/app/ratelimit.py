"""공개 쓰기 경로(방문 기록·피드백)의 가벼운 속도 제한.

이 경로들은 LLM을 부르지 않아 비용은 없지만, 무작위 visitor_id로 끝없이 보내면 SQLite 행과
쓰기 잠금이 늘어 규정 질문까지 느려진다(보안 점검 2026-12-21). 운영은 인스턴스 하나라
프로세스 안 계수로 충분하다 — 재시작하면 초기화되지만 막으려는 것은 몰아치기다.
"""

import threading
import time
from datetime import datetime, timedelta, timezone

_KST = timezone(timedelta(hours=9))
_lock = threading.Lock()
# (이름, 키) → [분 창 시작, 분 창 횟수, 날짜, 그날 횟수]
_seen: dict[tuple[str, str], list] = {}
_MAX_KEYS = 50_000  # 키가 이만큼 쌓이면(주소를 바꿔 가며 보낼 때) 지난 날짜 것부터 비운다


def allow(name: str, key: str | None, per_minute: int, per_day: int, now: float | None = None) -> bool:
    """name 경로에서 key(IP 해시)가 지금 한 번 더 보내도 되면 True. key가 없으면 'none' 하나로 센다."""
    now = time.time() if now is None else now
    today = datetime.fromtimestamp(now, _KST).strftime("%Y-%m-%d")
    k = (name, key or "none")
    with _lock:
        if len(_seen) >= _MAX_KEYS:
            for old in [x for x, v in _seen.items() if v[2] != today]:
                del _seen[old]
            if len(_seen) >= _MAX_KEYS:
                _seen.clear()
        rec = _seen.get(k)
        if rec is None or rec[2] != today:
            rec = _seen[k] = [now, 0, today, 0]
        if now - rec[0] >= 60:
            rec[0], rec[1] = now, 0
        if rec[1] >= per_minute or rec[3] >= per_day:
            return False
        rec[1] += 1
        rec[3] += 1
        return True


def reset() -> None:
    """테스트용."""
    with _lock:
        _seen.clear()
