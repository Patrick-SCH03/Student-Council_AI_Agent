"""앱 전역 설정. .env를 로드하고, 모델 키가 없으면 목업 모드로 동작한다."""

import os
import secrets
from pathlib import Path

from dotenv import load_dotenv

load_dotenv()

# 릴리스 태그와 같이 올린다. /api/health로 배포본이 어떤 버전인지 확인한다.
APP_VERSION = "3.15.0"

# 질문 분류·규정 검토·감사 분석·종합 조정·문서 OCR은 Claude, 검색 임베딩은 Gemini(기본) 또는 Voyage가 맡는다.
CLAUDE_API_KEY: str | None = os.getenv("CLAUDE_API_KEY") or os.getenv("ANTHROPIC_API_KEY") or None
CLAUDE_MODEL: str = os.getenv("CLAUDE_MODEL", "claude-haiku-5-5")
# effort는 사고 깊이·출력량을 함께 정한다. 2026-10-13 A/B에서 low가 지연 목표에 맞았다.
CLAUDE_EFFORT: str = os.getenv("CLAUDE_EFFORT", "low")
# Claude 호출 타임아웃(초). Haiku·low는 단계당 5~10초라 30초면 충분하다. 더 큰 모델이나 높은 effort로
# 바꾸면 함께 올린다 — 낮으면 매번 타임아웃 → 재시도로 지연·비용만 겹친다.
CLAUDE_TIMEOUT: float = float(os.getenv("CLAUDE_TIMEOUT") or (30 if CLAUDE_EFFORT == "low" else 90))

# 검색 임베딩 공급자 (gemini | voyage). 바꾸면 벡터 공간이 달라 전체 재색인이 필요하다.
# Voyage는 Gemini 프로젝트가 막혔을 때(2026-10-24 정지)를 대비한 예비 경로로 남겨 둔다.
EMBEDDING_PROVIDER: str = (os.getenv("EMBEDDING_PROVIDER") or "gemini").strip().lower()
if EMBEDDING_PROVIDER not in ("gemini", "voyage"):
    print(f"EMBEDDING_PROVIDER={EMBEDDING_PROVIDER!r}는 알 수 없는 값이라 gemini로 동작한다")
    EMBEDDING_PROVIDER = "gemini"

GEMINI_API_KEY: str | None = os.getenv("GEMINI_API_KEY") or None
# 옛 설정값("models/gemini-embedding-2")도 받는다 — 접두어가 겹치면 요청 경로·컬렉션 이름이 깨진다
GEMINI_EMBEDDING_MODEL: str = os.getenv("GEMINI_EMBEDDING_MODEL", "gemini-embedding-2").removeprefix("models/")
VOYAGE_API_KEY: str | None = os.getenv("VOYAGE_API_KEY") or None
VOYAGE_EMBEDDING_MODEL: str = os.getenv("VOYAGE_EMBEDDING_MODEL", "voyage-4")

EMBEDDING_API_KEY: str | None = GEMINI_API_KEY if EMBEDDING_PROVIDER == "gemini" else VOYAGE_API_KEY
EMBEDDING_MODEL: str = GEMINI_EMBEDDING_MODEL if EMBEDDING_PROVIDER == "gemini" else VOYAGE_EMBEDDING_MODEL

# Claude 키와 고른 공급자의 임베딩 키가 모두 있어야 실제로 동작한다.
# 하나라도 없으면 LLM·임베딩 호출 없이 전체 플로우를 검증하는 목업 모드.
MOCK_MODE: bool = not (CLAUDE_API_KEY and EMBEDDING_API_KEY)

DATA_DIR = Path(os.getenv("DATA_DIR", Path(__file__).resolve().parent.parent / "data"))
CHROMA_DIR = DATA_DIR / "chroma"
SQLITE_PATH = DATA_DIR / "app.sqlite3"
# LLM OCR은 같은 PDF에도 매번 다른 텍스트를 내놓는다. 결과를 남겨 재색인 시 재사용한다.
OCR_CACHE_DIR = DATA_DIR / "ocr_cache"

# 최초 실행 시 적용되는 기본값 (0 = 무제한).
# 이후 값은 settings 테이블에 저장되며 관리자 대시보드에서 조절한다.
DEFAULT_LIMITS: dict[str, int] = {
    "daily_limit_total": int(os.getenv("DAILY_LIMIT_TOTAL", "300")),
    "daily_limit_per_user": int(os.getenv("DAILY_LIMIT_PER_USER", "20")),
    # visitor_id는 저장소를 비우면 초기화되므로 IP 기준으로 한 번 더 막는다.
    # 학내 공용 Wi-Fi를 고려해 사용자당 한도보다 여유 있게 잡았다.
    "daily_limit_per_ip": int(os.getenv("DAILY_LIMIT_PER_IP", "60")),
    # 동일 질문 재사용 시간. 문서를 새로 색인하면 캐시를 비우므로 길게 두지 않는다.
    "cache_ttl_hours": int(os.getenv("CACHE_TTL_HOURS", "24")),
}

# 미설정 시 관리자 엔드포인트를 열어두지 않고 503으로 차단한다 (공개 배포 사고 방지).
ADMIN_TOKEN: str | None = os.getenv("ADMIN_TOKEN") or None


def _stored_salt() -> str | None:
    """볼륨에 한 번 만들어 두는 무작위 값. 서명·해시 열쇠를 ADMIN_TOKEN과 나눈다 — 토큰을 바꿔도 한도·피드백이 그대로이고,
    서명이 새도 토큰을 짐작할 실마리가 되지 않는다. 값은 화면·로그·백업에 나오지 않는다.

    ADMIN_TOKEN이 없는 로컬은 만들지 않는다(서명이 필요한 기능이 꺼진 상태 그대로). 쓰지 못하면 None → ADMIN_TOKEN.
    """
    if not ADMIN_TOKEN:
        return None
    path = DATA_DIR / "hash_salt"
    try:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        # 다 쓴 파일을 이름만 붙인다(이미 있으면 그대로) — 도중에 꺼져도 반쪽짜리 값이 남지 않는다
        if not path.exists():
            draft = DATA_DIR / f"hash_salt.{secrets.token_hex(4)}"
            fd = os.open(draft, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            try:
                with os.fdopen(fd, "w", encoding="ascii") as f:
                    f.write(secrets.token_hex(32))
                try:
                    os.link(draft, path)
                except FileExistsError:
                    pass
            finally:
                draft.unlink(missing_ok=True)
        value = path.read_text(encoding="ascii").strip()
    except (OSError, ValueError) as e:
        print(f"해시 열쇠 파일을 쓰지 못해 ADMIN_TOKEN을 쓴다: {type(e).__name__}")
        return None
    if len(value) < 32:
        print("해시 열쇠 파일이 온전하지 않아 ADMIN_TOKEN을 쓴다")
        return None
    return value


# IP 원문은 저장하지 않고 이 값을 섞은 해시만 남긴다.
IP_HASH_SALT: str = os.getenv("IP_HASH_SALT") or _stored_salt() or ADMIN_TOKEN or "inha-sc-local"
# 위 값이 공개 상수로 떨어졌는지. 그 상태로 서명을 만들면 누구나 계산할 수 있어
# 서명이 필요한 기능(피드백)은 끈다 — 관리자 API의 fail-closed와 같은 원칙.
SIGNING_KEY_IS_PUBLIC: bool = not (os.getenv("IP_HASH_SALT") or ADMIN_TOKEN)

# 토큰 단가는 app/pricing.py (모델별·적용일별 공식 정가)

# 운영 지표·방문·분석 기록 보존 기간(일). 지나면 기동 시 삭제한다.
RETENTION_DAYS: int = int(os.getenv("RETENTION_DAYS", "365"))
# 동시에 LLM 파이프라인을 돌리는 요청 상한. 한도는 완료된 요청만 세므로,
# 응답이 끝나기 전에 몰려오는 요청을 여기서 막는다 (비용 폭주 방지).
MAX_INFLIGHT_TOTAL: int = int(os.getenv("MAX_INFLIGHT_TOTAL", "5"))
# 업무 도구(문서 검토·사업계획서·법령 등) 전체의 하루 비용 상한(USD, 0이면 끔). 계정별 횟수 한도 위의 안전망 —
# 평소 하루 몇 센트라 닿을 일이 없고, 계정 여럿·비싼 입력으로 비용이 튈 때만 멈춘다 (app/quota.py)
TOOL_DAILY_USD: float = float(os.getenv("TOOL_DAILY_USD", "3"))
# 이벤트 루프가 이 시간(초) 넘게 멈추면 프로세스를 끝내 Railway가 다시 띄우게 한다 (0이면 끔). app/main.py _watchdog
# 감시가 10초마다 타이머를 다시 맞추므로, 10초 이하로 두면 멀쩡한 서버가 스스로 꺼진다 — 켤 때는 30초 아래로 내려가지 않는다
HANG_EXIT_SECONDS: int = int(os.getenv("HANG_EXIT_SECONDS", "90"))
if 0 < HANG_EXIT_SECONDS < 30:
    HANG_EXIT_SECONDS = 30

# ---- 로그인 (v3: 문서 검토·법령 점검표·작업함만. 규정 질문은 익명)
# Google OAuth 웹 클라이언트 ID (공개값). 없으면 로그인 API가 503으로 닫힌다.
GOOGLE_CLIENT_ID: str | None = os.getenv("GOOGLE_CLIENT_ID") or None
# 이 도메인 학교 계정만 받는다 — 토큰의 hd와 이메일 끝을 함께 확인한다.
AUTH_EMAIL_DOMAIN: str = (os.getenv("AUTH_EMAIL_DOMAIN") or "inha.edu").strip().lower()
# 사람 관리자(쉼표 구분 이메일). 스크립트용 ADMIN_TOKEN과 별개.
ADMIN_EMAILS: frozenset[str] = frozenset(
    e.strip().lower() for e in os.getenv("ADMIN_EMAILS", "").split(",") if e.strip()
)
SESSION_TTL_DAYS: int = int(os.getenv("SESSION_TTL_DAYS", "14"))
# __Host- 접두어: 브라우저가 Secure·Path=/·Domain 없음일 때만 받아 들여, 같은 사이트의 다른 하위 도메인이
# 이 이름의 쿠키를 심거나 덮어쓰지 못한다(쿠키 고정 막기). 옛 이름 'sid'는 그 세션이 끝날 때까지(최대 14일) 읽기만 한다.
SESSION_COOKIE: str = "__Host-sid"
LEGACY_SESSION_COOKIE: str = "sid"
# 규정 질문 한 건의 전체 시간 상한(초). 실측 평균 11초 — 단계별 재시도가 겹쳐 길어진 요청만 끊는다
CHAT_TIMEOUT_SECONDS: int = max(60, int(os.getenv("CHAT_TIMEOUT_SECONDS", "180")))

CORS_ORIGINS: list[str] = [
    o.strip() for o in os.getenv("CORS_ORIGINS", "http://localhost:3000").split(",") if o.strip()
]

for _dir in (DATA_DIR, CHROMA_DIR, OCR_CACHE_DIR):
    _dir.mkdir(parents=True, exist_ok=True)
