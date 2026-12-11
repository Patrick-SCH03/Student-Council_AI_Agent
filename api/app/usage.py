"""업무 메뉴 사용 기록 (학교 계정 로그인, 내용 없음).

POST /api/usage {kind, failed?}  브라우저 안에서 끝나 서버가 모르는 동작(메뉴 열기·Word 받기·복사·작업함 저장·
제출 zip·감사 칸 채우기·점검표 주제)을 지표에 route 'review-use-<kind>'로 한 줄 남긴다.
서버만 아는 무료 동작(사업계획서 고쳐 다시 만들기·공문 번호 대장 기록)은 note_quietly()로 같은 꼴로 남긴다.
관리자 패널 '메뉴별 사용 현황'(db.menu_usage)과 회원 관리가 센다.

남기는 것은 계정·기능 이름·시각·성공/실패뿐 — 입력한 글·문서·파일 이름·금액은 받지 않는다
(개인정보처리방침 '업무 도구 이용 기록': 계정, 쓴 기능, 이용 시각, 성공·실패).
기능 이름은 아래 ALLOWED에 있는 것만 받는다 — 화면이 아무 글이나 지표에 쌓지 못하게.
'review-' 접두어라 규정 질문 한도·질의 집계에서 빠진다(유료 한도는 route를 정확히 맞춰 세므로 섞이지 않는다).
"""

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app import db
from app.auth import current_user, origin_guard
from app.privacy import brief

router = APIRouter(prefix="/api/usage", dependencies=[Depends(origin_guard)])  # 읽기 외 요청은 Origin 검사 (CSRF)

# 화면의 id와 같아야 한다 — web/src/app/write/page.tsx KINDS, web/src/lib/checklists.ts CHECKLISTS, auditkit-model KIT(12칸)
WRITE_FORMS = ("payment", "incident", "change", "letter", "appoint", "pledge", "scholar", "settle", "minutes")
CHECKLIST_TOPICS = ("fee", "privacy", "liquor", "sponsor", "copyright", "groupbuy", "safety")
# 사업으로 찾기 (web/src/lib/projects.ts PROJECTS id)
CHECKLIST_PROJECTS = ("snack", "hof", "sports", "assembly", "mt", "lecture", "event", "rental", "groupbuy", "festival", "club", "office")
AUDIT_SLOTS = range(1, 13)

ALLOWED = frozenset(
    [f"open-{m}" for m in db.MENUS]
    + [f"open-checklist-{t}" for t in CHECKLIST_TOPICS]  # 본 점검표 주제 (하루 한 번)
    + [f"open-checklist-project-{p}" for p in CHECKLIST_PROJECTS]  # 본 사업 (하루 한 번)
    + ["plan-word", "plan-copy", "plan-save", "plan-edit"]
    + ["review-table", "review-recheck", "review-save"]
    + [f"write-{f}" for f in WRITE_FORMS]  # Word·엑셀 받기
    + [f"write-{f}-copy" for f in WRITE_FORMS]
    + ["write-minutes-save", "write-letter-number"]
    + ["audit-zip", "audit-bulk", "audit-check", "audit-organize", "audit-settle-fix", "audit-form-fix"]
    + [f"audit-slot-{n}" for n in AUDIT_SLOTS]
    + [f"audit-none-{n}" for n in AUDIT_SLOTS]
    + [f"checklist-{t}-done" for t in CHECKLIST_TOPICS]
    + [f"checklist-project-{p}-done" for p in CHECKLIST_PROJECTS]
    + ["checklist-consent-copy"]
)
# 계정당 하루 한 번만 — 메뉴·주제 열기, 그리고 칸을 고칠 때마다 서버가 다시 계산하는 사업계획서(입력마다 부르므로)
ONCE_A_DAY = frozenset(k for k in ALLOWED if k.startswith("open-")) | {"plan-edit"}
DAILY_CAP = 300  # 계정당 하루 기록 상한 — 넘으면 조용히 버린다(DB를 채우는 장난 막기, 화면 동작은 그대로)
FAILED = "화면에서 만들기 실패"  # 실패 종류는 정해진 문구 하나 — 화면이 보낸 글은 남기지 않는다


class UseIn(BaseModel):
    kind: str = Field(max_length=60)
    failed: bool = False


def note(user: dict, kind: str, failed: bool = False) -> bool:
    """사용 기록 한 줄. 모르는 기능이면 ValueError, 하루 한 번·하루 상한에 걸리면 False."""
    if kind not in ALLOWED:
        raise ValueError(kind)
    return db.add_use(
        db.USE_PREFIX + kind,
        db.metric_key(user.get("google_sub"), user["id"]),
        is_admin=user["role"] == "admin",
        error=FAILED if failed else None,
        once_a_day=kind in ONCE_A_DAY,
        daily_cap=DAILY_CAP,
    )


def note_quietly(user: dict, kind: str) -> None:
    """서버 쪽 동작 기록 — 기록이 실패해도 본래 요청은 그대로 성공시킨다."""
    try:
        note(user, kind)
    except Exception as e:  # noqa: BLE001
        print(f"사용 기록 실패, 건너뜀: {brief(e)}")


@router.post("")
def record_use(body: UseIn, user: dict = Depends(current_user)) -> dict:
    try:
        return {"recorded": note(user, body.kind, body.failed)}
    except ValueError:
        raise HTTPException(status_code=422, detail="알 수 없는 기록이에요.") from None
