"""문서 검토 흐름: 파일 → 예산 구조 추출 → 계산 검사 → 규정 메모.

LLM이 막히면 규칙 기반 추출(heuristic)로 이어 간다 — 사용자가 확인 화면에서 고칠 수 있으니 멈추지 않는다.
메모(LLM)가 실패해도 계산 검사 결과는 그대로 돌려준다.
"""

import asyncio
import re
from contextlib import nullcontext
from dataclasses import dataclass, field
from collections.abc import Callable
from typing import Literal

from pydantic import BaseModel, Field

from app import pricing
from app.config import CLAUDE_MODEL, MOCK_MODE
from app.privacy import brief, mask_text, tame
from app.prompt_text import plain
from app.rag import store
from app.review import prompts
from app.review.extract import Extracted
from app.review.heuristic import heuristic_extract
from app.review.isolate import extract_file
from app.review.models import BudgetDoc, Finding
from app.review.rules import check_budget
from app.review.sheets import table_text
from app.review.textcheck import check_text

# 문서 내용에서 찾을 주제 → 규정 검색어. 문서에 낱말이 있을 때만 그 조항을 찾아 메모 근거로 쓴다.
TOPICS: dict[str, tuple[tuple[str, ...], str]] = {
    "주류": (("주류", "소주", "맥주", "양주", "술집", "주점"), "주류 구매 예산 집행 목적 외 사용"),
    "상품권": (("상품권", "기프티콘", "포인트", "경품", "상금"), "상품권 경품 상금 지급 증빙"),
    "사례금": (("사례금", "강사비", "멘토비", "섭외비", "수당", "인건비", "인력비"), "사례금 수당 개인 현금 교부 수령증"),
    "개인정보": (("학번", "연락처", "전화번호", "질환", "명단", "재학증명"), "개인정보 수집 동의 파기"),
    "후원": (("후원", "협찬", "제휴", "기부"), "후원 협찬 기부금 수입 처리"),
    "추경": (("추가경정", "추경", "추후 인준", "사후"), "추가경정예산 확정 전 집행 금지"),
    "계좌": (("명의", "통장", "계좌"), "공금전용계좌 수입 현금 보관"),
}
BASE_QUERY = "예산 집행 지출 증빙 예비비"
# 추출은 표를 옮겨 적는 일이라 생각 없이 쓴다: 표본 14건 검출 12/12 그대로, 문서당 9~12초 → 3~4초 (2026-12-02 실측).
# 준비된 스키마로는 2.5~5초면 끝난다. 50초를 넘기면 스키마가 식은 것(24시간 미사용 → 다시 준비에 100초 안팎)이라
# 기다리지 않고 규칙 기반으로 넘어가고, 뒤에서 다시 준비해 둔다. 2026-12-01 운영에서 113초를 기다린 일이 있었다.
EXTRACT_TIMEOUT = 45
EXTRACT_DEADLINE = 50
NOTES_TIMEOUT = 60
FIX_TIMEOUT = 40
MAX_FIX_TEXT = 30_000
WARM_EVERY = 6 * 60 * 60  # 스키마 준비 상태는 마지막 사용 뒤 24시간 유지된다 — 6시간마다 다시 써 둔다
MAX_NOTES = 3

# 계산 검사가 이미 잡은 주제 — 메모가 같은 말을 되풀이하지 않게 거른다
_COVERED = {
    "vat": ("VAT", "부가세"),
    "personal_account": ("명의", "통장", "계좌"),
    "account_number": ("계좌번호",),
    "sensitive": ("질환", "약물", "민감"),
    "cash": ("현금",),
    "reserve": ("예비비",),
    "korean_amount": ("한글",),
    "weekday": ("요일",),
    "event_year": ("연도",),
}


@dataclass
class Usage:
    input_tokens: int = 0
    output_tokens: int = 0
    cost_usd: float = 0.0

    def add(self, payload: dict) -> None:
        u = payload.get("usage") or {}
        i, o = int(u.get("input_tokens", 0)), int(u.get("output_tokens", 0))
        self.input_tokens += i
        self.output_tokens += o
        self.cost_usd += pricing.cost_usd(u.get("model") or CLAUDE_MODEL, i, o, int(u.get("cached_tokens", 0)))


@dataclass
class ExtractResult:
    file: Extracted
    doc: BudgetDoc
    method: str  # ai | rule
    usage: Usage = field(default_factory=Usage)


_UNIT_LINE = re.compile(r"(?<![\d,])1\s*(?:EA|ea|개|인분|세트|인)(?![가-힣A-Za-z])|개당|단가")


def drop_unit_price_lines(doc: BudgetDoc) -> BudgetDoc:
    """'세트 1EA 7,700원' 같은 단가 줄이 지출 줄로 들어왔으면 뺀다 — 빼야 합계가 맞을 때만.

    실제 표에 단가가 한 줄로 적혀 있어 추출이 줄로 옮기는 일이 있었다(2026-11-28 평가). 합계가 맞지 않게 되면
    그대로 둔다(진짜 불일치일 수 있다).
    """
    for name in ("income", "expense"):
        lines, total = getattr(doc, name), getattr(doc, f"{name}_total")
        if total is None or any(line.amount is None for line in lines):
            continue
        current = sum(line.amount for line in lines)  # type: ignore[misc]
        unit = [line for line in lines if _UNIT_LINE.search(line.item)]
        if current != total and unit and current - sum(line.amount for line in unit) == total:  # type: ignore[misc]
            doc = doc.model_copy(update={name: [line for line in lines if line not in unit]})
    return doc


_parse_slots = asyncio.Semaphore(2)  # 파일 읽기(CPU) 동시 실행 — LLM 자리와 따로 세어, 무거운 파일이 다른 도구의 LLM 자리를 잡지 않게


async def extract(filename: str, data: bytes, usage: Usage | None = None, turn: asyncio.Lock | None = None) -> ExtractResult:
    """turn을 주면 파일 읽기 동안만 그 잠금을 쥔다 (한 사람이 파서 자리를 모두 차지하지 못하게)."""
    async with turn or nullcontext(), _parse_slots:
        file = await asyncio.to_thread(extract_file, filename, data)
    usage = usage if usage is not None else Usage()
    masked = mask_text(file.text)
    if MOCK_MODE:
        return ExtractResult(file, heuristic_extract(filename, file.text), "rule", usage)
    from app.agents import claude_agents

    from app.quota import llm_slots

    try:
        async def call() -> BudgetDoc:
            for attempt in (1, 2):
                try:
                    return await claude_agents.structured(
                        prompts.EXTRACT_SYSTEM,
                        prompts.EXTRACT_USER.format(filename=plain(mask_text(filename)), text=plain(masked)),
                        BudgetDoc,
                        on_usage=usage.add,
                        timeout=EXTRACT_TIMEOUT,
                        think=False,
                        retries=0,  # 시간 초과 뒤 다시 부르면 같은 문서로 한 번 더 과금되고 상한에 걸려 버려진다
                    )
                except Exception as e:  # noqa: BLE001
                    if attempt == 2 or not _transient(e):
                        raise
                    await asyncio.sleep(1)  # 잠깐의 과부하·연결 끊김은 한 번 더 (과금 전 실패). 전체 상한은 아래 그대로

        async with llm_slots:
            doc = await asyncio.wait_for(call(), EXTRACT_DEADLINE)
        return ExtractResult(file, drop_unit_price_lines(doc), "ai", usage)
    except Exception as e:  # noqa: BLE001 - 추출 실패는 규칙 기반으로 이어 간다
        print(f"문서 검토 추출 실패, 규칙 기반으로 진행: {brief(e)}")
        if isinstance(e, TimeoutError) or "timeout" in type(e).__name__.lower():
            rewarm()  # 스키마가 식었을 가능성이 크다 — 다음 사람은 기다리지 않게
        return ExtractResult(file, heuristic_extract(filename, file.text), "rule", usage)


def _transient(e: Exception) -> bool:
    """바로 다시 부르면 될 만한 오류: 429·5xx·연결 끊김. 시간 초과는 아니다(스키마가 식었으면 또 기다린다)."""
    if "timeout" in type(e).__name__.lower() or isinstance(e, TimeoutError):
        return False
    return getattr(e, "status_code", None) in (429, 500, 502, 503, 529) or type(e).__name__ == "APIConnectionError"


_warming: asyncio.Task | None = None


def rewarm() -> None:
    """뒤에서 스키마를 다시 준비한다 (이미 하는 중이면 그대로 둔다)."""
    global _warming
    if _warming is None or _warming.done():
        _warming = asyncio.create_task(warm_up())


async def keep_warm() -> None:
    """기동 때 한 번, 그 뒤 6시간마다 스키마를 써 둔다 — 며칠 만에 온 첫 사용자도 기다리지 않게 (호출당 약 $0.0005)."""
    while True:
        await warm_up()
        await asyncio.sleep(WARM_EVERY)


async def warm_up() -> None:
    """추출·메모·고치는 방법 스키마를 한 번 써 둔다 (keep_warm이 기동 때와 6시간마다 부른다).

    구조화 출력은 새 스키마를 처음 쓸 때 문법을 컴파일하느라 100초 가까이 걸렸다(2026-11-28 실측).
    첫 사용자가 그 시간을 기다리지 않게 아주 짧은 문서로 미리 부른다 (호출당 $0.001 미만).
    실제 호출과 같은 설정(추출은 생각 끔)으로 불러야 한다 — 설정이 다르면 준비가 따로 된다(2026-12-02 첫 호출 48초).
    """
    if MOCK_MODE:
        return
    from app.agents import claude_agents

    sample = "1) 수입\n항목 금액\n자치비 1,000원\n합계 1,000원"
    # 스키마를 함께 예열한다 (차례로 하면 메모 스키마가 기동 뒤 200초쯤에야 준비됐다)
    results = await asyncio.gather(
        claude_agents.structured(
            prompts.EXTRACT_SYSTEM, prompts.EXTRACT_USER.format(filename="warmup.pdf", text=sample),
            BudgetDoc, on_usage=lambda _u: None, timeout=180, think=False,
        ),
        claude_agents.structured(
            prompts.NOTES_SYSTEM, prompts.NOTES_USER.format(regulations="", already="(없음)", text=sample),
            _Notes, on_usage=lambda _u: None, timeout=180,
        ),
        claude_agents.structured(
            prompts.FIX_SYSTEM, prompts.FIX_USER.format(finding="title: 지출 합계가 맞지 않아요", text=sample),
            _Fix, max_tokens=FIX_TOKENS, on_usage=lambda _u: None, timeout=180,
        ),
        *_audit_warmups(claude_agents),
        return_exceptions=True,
    )
    for e in results:
        if isinstance(e, Exception):  # 예열 실패는 서비스에 영향이 없다
            print(f"문서 검토 예열 실패, 건너뜀: {brief(e)}")


# 16×16 흰 PNG — 영수증 스키마를 이미지 입력과 같은 설정으로 예열한다
_BLANK_PNG = (
    "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFElEQVR42mP4TyJgGNUwqmH4agAAr639H23ooMoAAAAASUVORK5CYII="
)


def _audit_warmups(claude_agents) -> list:
    """정기감사 대비(app/auditkit/ai.py)의 두 스키마도 실제 호출과 같은 설정으로 써 둔다."""
    from app.auditkit import ai

    image = [{"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": _BLANK_PNG}},
             {"type": "text", "text": "이 영수증의 결제 금액·거래일·상호를 옮겨 적어 주세요."}]
    return [
        claude_agents.structured(ai.RECEIPT_SYSTEM, image, ai.ReceiptRead, max_tokens=400, on_usage=lambda _u: None,
                                 timeout=180, think=False),
        claude_agents.structured(ai.CONTENT_SYSTEM, ai.content_prompt([{"name": "간식 나눔", "content": "간식을 나눠 줌"}]),
                                 ai.ContentCheck, max_tokens=3000, on_usage=lambda _u: None, timeout=180, think=False),
    ]


def merge(findings: list[Finding]) -> list[Finding]:
    """같은 검사가 같은 제목으로 여러 번 나오면 하나로 묶고 위치를 모은다. 등급 순으로 정렬."""
    merged: dict[tuple[str, str], Finding] = {}
    for f in findings:
        key = (f.code, f.title)
        if key in merged:
            where = mask_text(f.where)
            if where and where not in merged[key].where:
                merged[key].where = f"{merged[key].where} · {where}" if merged[key].where else where
        else:
            # 원문에서 뽑은 사업명·셀 이름이 제목·위치에 들어간다 — 화면·개선 자료로 나가기 전에 한 곳에서 가린다
            merged[key] = f.model_copy(update={"title": mask_text(f.title), "detail": mask_text(f.detail), "where": mask_text(f.where)})
    order = {"위반 소지": 0, "보완 필요": 1, "확인 필요": 2}
    return sorted(merged.values(), key=lambda f: order[f.level])


def source_findings(file: Extracted) -> list[Finding]:
    """원문·파일 자체 검사. 마스킹 전 원문으로 해야 계좌번호 노출 같은 것을 찾는다 — 추출할 때 한 번 한다."""
    text = table_text(file.text) if file.kind == "xlsx" else file.text
    return merge([*file.findings, *check_text(text)])


def check(doc: BudgetDoc, source: list[Finding]) -> list[Finding]:
    """사용자가 확인한 예산 구조의 계산 검사 + 원문 검사 결과 (LLM 없음, 즉시)."""
    return merge([*source, *check_budget(doc)])


def _topics(text: str) -> list[str]:
    return [name for name, (words, _q) in TOPICS.items() if any(w in text for w in words)]


def _regulations(text: str) -> list[tuple[str, str]]:
    """문서 주제로 찾은 규정 조각 (규정 이름, 본문). 메모 근거는 이 안에서만 확인한다."""
    queries = [BASE_QUERY, *(TOPICS[t][1] for t in _topics(text))]
    seen, parts = set(), []
    for q in queries:
        for hit in store.search(q, k=3, doc_type="regulation", max_per_source=2):
            key = (hit["doc_id"], hit["chunk_index"])
            if key in seen:
                continue
            seen.add(key)
            parts.append((store.doc_title(hit["source_file"]), hit["text"]))
    return parts[:12]


def _regulation_text(parts: list[tuple[str, str]]) -> str:
    return "\n\n".join(f"[{title}]\n{body}" for title, body in parts)


class _Note(BaseModel):
    level: Literal["보완 필요", "확인 필요"]
    title: str
    detail: str = ""
    basis: str = Field(default="", description="「문서명」 제N조 제M항. <regulations>에 없으면 빈 문자열")
    quote: str = Field(default="", description="이 점이 걸리는 문서 원문 구절 그대로 (30자 이내)")


class _Notes(BaseModel):
    notes: list[_Note] = Field(default_factory=list, description="최대 3개. 없으면 빈 목록")


_CITE = re.compile(r"「([^」]+)」\s*제\s*(\d+)\s*조(?:\s*의\s*(\d+))?(?:\s*제\s*(\d+)\s*항)?")


def _squash_text(t: str) -> str:
    """구절 대조용: 공백·줄바꿈·표 칸 구분·따옴표·쌍점을 없앤다 (모델이 옮기며 띄어쓰기·따옴표를 바꿔도 같은 구절로 본다)."""
    return re.sub(r"[\s|·ㆍ:'\"‘’“”「」]", "", t)


def _quoted(quote: str, source: str) -> bool:
    """메모가 옮긴 구절이 문서에 있는가. 말줄임('…', '...')으로 나뉘면 6자 이상 조각 하나만 있어도 된다. 4자 미만 인용은 근거가 못 된다."""
    whole = _squash_text(re.sub(r"…|\.{3}", "", quote))
    if len(whole) < 4:
        return False
    if whole in source:
        return True
    parts = [p for p in (_squash_text(x) for x in re.split(r"…|\.{3}", quote)) if p]
    if len(parts) > 1 and sum(map(len, parts)) >= 6 and all(p in source for p in parts):
        return True  # '주류 구매 … 학생회비'처럼 조각마다 원문에 있다
    return any(len(p) >= 6 and p in source for p in parts)


def _norm_title(t: str) -> str:
    return re.sub(r"[\s·ㆍ「」\[\]]", "", t)


_HEADING = re.compile(r"제\s*\d+\s*조(?:\s*의\s*\d+)?\s*\(")


def _article_text(body: str, num: str, sub: str | None) -> str | None:
    """조각에서 '제N조(제목)'로 시작하는 그 조의 본문만 (다음 조 제목 앞까지). 본문 속 '제N조' 참조는 조 본문이 아니다."""
    head = re.search(rf"제\s*{num}\s*조" + (rf"\s*의\s*{sub}" if sub else "") + r"\s*\(", body)
    if not head:
        return None
    rest = body[head.end():]
    nxt = _HEADING.search(rest)
    return body[head.start(): head.end() + (nxt.start() if nxt else len(rest))]


def _has_paragraph(article: str, para: int) -> bool:
    """항 표시는 줄머리(또는 조 제목 바로 뒤)의 숫자·①. 색인 원문은 PDF 추출로 ①이 '1 '이 된다."""
    mark = rf"(?:{para}|{chr(0x2460 + para - 1)})" if 1 <= para <= 20 else str(para)
    return bool(re.search(rf"(?:^|\n|\))\s*{mark}\s", article))


def _verified_basis(basis: str, parts: list[tuple[str, str]]) -> str:
    """메모가 든 「규정」 제N조가 검색한 같은 규정 조각에 조 제목으로 있을 때만 근거로 남긴다.

    조 번호만 아무 데서나 찾던 때는 다른 규정의 같은 번호, 본문 속 참조, 다른 조의 항을 근거로 보여 줄 수 있었다
    (2026-11-28 교차 리뷰). 항은 그 조 본문에서 확인될 때만 붙이고, 아니면 조까지만 남긴다. 하나도 없으면 빈 문자열.
    """
    verified = []
    for m in _CITE.finditer(basis):
        title, num, sub, para = m.groups()
        want = _norm_title(title)
        for doc_title, body in parts:
            have = _norm_title(doc_title)
            article = _article_text(body, num, sub) if want and (want in have or have in want) else None
            if article is None:
                continue
            cite = f"「{title}」 제{num}조" + (f"의{sub}" if sub else "")
            if para and _has_paragraph(article, int(para)):
                cite += f" 제{para}항"
            verified.append(cite)
            break
    return " · ".join(dict.fromkeys(verified))


def _already_covered(note: _Note, findings: list[Finding]) -> bool:
    codes = {f.code for f in findings}
    return any(code in codes and any(w in note.title for w in words) for code, words in _COVERED.items())


async def notes(doc: BudgetDoc, text: str, already: list[Finding], usage: Usage | None = None) -> tuple[list[Finding], Usage]:
    """규정 해석이 필요한 메모. 목업이면 빈 목록. usage를 넘기면 실패해도 그때까지의 사용량이 거기 남는다."""
    usage = usage if usage is not None else Usage()
    if MOCK_MODE:
        return [], usage
    from app.agents import claude_agents

    parts = await asyncio.to_thread(_regulations, text)
    regulations = _regulation_text(parts)
    # 메모는 확인 표보다 먼저 시작해 계산 검사(합계·예비비 등) 결과를 받지 못한다 — 여기서 함께 돌려 같은 지적을 되풀이하지 않게.
    # 다만 그 결과는 모델에 알리기만 한다. 메모를 기계적으로 거르는 건 화면이 보낸 지적뿐 — 확정 전 추출값으로 낸 지적(잘못 읽은
    # 예비비 등)은 사용자가 표를 고치면 사라지는데, 그걸로 관련 메모까지 지우면 둘 다 안 보인다 (Fable 리뷰)
    told = dict.fromkeys(f.title[:120] for f in [*already, *check_budget(doc)])
    already_text = "\n".join(f"- {t}" for t in told)[:4000] or "(없음)"  # 화면이 보낸 값이라 길이를 묶는다
    result = await claude_agents.structured(
        prompts.NOTES_SYSTEM,
        prompts.NOTES_USER.format(regulations=plain(regulations), already=plain(already_text), text=plain(mask_text(text)[:30_000])),
        _Notes,
        on_usage=usage.add,
        timeout=NOTES_TIMEOUT,
    )
    found = []
    source = _squash_text(mask_text(text))
    for i, n in enumerate(result.notes[:MAX_NOTES]):
        if _already_covered(n, already):
            continue
        # 문서에서 옮긴 구절이 실제로 없으면 문서에 근거하지 않은 일반론이다 — 내보내지 않는다 (2026-11-28 파일럿)
        if not _quoted(n.quote, source):
            continue
        basis = _verified_basis(n.basis, parts)
        found.append(Finding(
            code=f"note:{i}",
            level=n.level if basis else "확인 필요",
            title=n.title[:80],  # 프롬프트 규칙(40자·1~2문장)을 넘겨 긴 글을 싣지 못하게
            detail=n.detail[:300],
            basis=basis,
        ))
    return found, usage


# ── 고치는 방법 (점검 사항 하나 → 고칠 원문 구절·고쳐 쓴 글·할 일) ──

FIX_TOKENS = 4000


class _Fix(BaseModel):
    quote: str = Field(default="", description="고칠 문서 원문 구절 그대로 (60자 이내). 원문에 고칠 구절이 없으면 빈 문자열")
    revised: str = Field(default="", description="quote를 고쳐 쓴 글. quote가 비었으면 문서에 더할 글. 쓸 게 없으면 빈 문자열")
    steps: list[str] = Field(default_factory=list, description="할 일 1~3개, 한 문장씩 해요체")


class FixOut(BaseModel):
    quote: str = ""
    revised: str = ""
    steps: list[str] = Field(default_factory=list)


# 금액 대조용 숫자: '1,234,000' → 1234000, '35만'·'35 만' → 350000, '3백만' → 3000000, '4.5만' → 45000.
# 100 미만은 '원'이 붙을 때만, %는 대조하지 않는다(항·순번·비율). '4천8백만'처럼 이어 쓰면 조각('4천')마다 대조해 버려진다
_AMOUNT = re.compile(r"(\d[\d,]{0,24})(?:\.(\d{1,6}))?[ \t]?(억|[십백천]?만|천|백)?[ \t]?(원|%)?")
_UNIT = {"억": 10**8, "천만": 10**7, "백만": 10**6, "십만": 10**5, "만": 10**4, "천": 1000, "백": 100}
# '사십팔만 원'처럼 한글 수로 쓴 금액은 대조할 수 없다 — 두 글자 이상 한글 수 + '원'
_HANGUL_AMOUNT = re.compile(r"(?<![가-힣])[일이삼사오육칠팔구십백천만억]{2,}[ \t]?원")


def _value(m: re.Match) -> int | None:
    """맞은 숫자의 금액. 단위 없는 소수는 None(금액이 아니다)."""
    whole = int(m[1].replace(",", ""))
    if not m[3]:
        return None if m[2] else whole
    return round(float(f"{whole}.{m[2] or 0}") * _UNIT[m[3]])


def _amounts(text: str) -> set[int]:
    out: set[int] = set()
    for m in _AMOUNT.finditer(text):
        out.add(int(m[1].replace(",", "")))
        v = _value(m)
        if v is not None:
            out.add(v)
    return out


def _doc_amounts(value) -> set[int]:
    if isinstance(value, dict):
        return set().union(*map(_doc_amounts, value.values())) if value else set()
    if isinstance(value, list):
        return set().union(*map(_doc_amounts, value)) if value else set()
    return {abs(value)} if isinstance(value, int) and not isinstance(value, bool) else set()


def _new_number(text: str, allowed: set[int]) -> bool:
    """점검 결과·문서·표에 없는 금액이 들어 있는가 (모델이 새로 계산하거나 지어낸 숫자)."""
    if _HANGUL_AMOUNT.search(text):
        return True
    for m in _AMOUNT.finditer(text):
        if m[4] == "%":
            continue
        v = _value(m)
        if v is None:
            if m[4] == "원":
                return True  # '1.5원' 같은 금액
            continue
        if (v >= 100 or m[4] == "원") and v not in allowed:
            return True
    return False


def _in_document(quote: str, squashed: str) -> bool:
    """고칠 구절이 문서에 통째로 있는가. 메모와 달리 말줄임 조각은 받지 않는다 — 화면이 원문 인용으로 보여 준다."""
    q = _squash_text(quote)
    return len(q) >= 2 and q in squashed


def _finding_text(f: Finding) -> str:
    parts = [f"level: {f.level}", f"title: {f.title[:200]}"]
    parts += [f"{k}: {v[:600]}" for k, v in (("detail", f.detail), ("basis", f.basis), ("where", f.where)) if v]
    return "\n".join(parts)


def _others_text(others: list[Finding]) -> str:
    """같은 문서의 다른 점검 사항 — 한 지적이 다른 지적 때문에 생겼는지(합계 ← 갹출 금액) 모델이 알아보게 한다."""
    lines = [f"- {o.title[:200]}: {o.detail[:300]}" for o in others[:10]]
    return "\n\n같은 문서의 다른 점검 사항:\n" + "\n".join(lines) if lines else ""


async def fix(
    finding: Finding, doc: BudgetDoc, text: str, usage: Usage | None = None, others: list[Finding] | None = None,
    system: str = prompts.FIX_SYSTEM, numbers: Callable[[str], str] = lambda s: s,
) -> tuple[FixOut, Usage]:
    """점검 사항 하나를 고치는 방법. 목업이면 자리 표시 안내 한 줄, 믿을 만한 초안이 없으면 빈 결과(화면이 안내한다).

    모델이 옮긴 구절은 문서에 실제로 있을 때만, 고쳐 쓴 글·할 일은 점검 결과·문서·표에 있는 금액만 쓸 때만 내보낸다 —
    계산은 서버가 이미 했으므로 모델이 새로 셈한 숫자는 믿지 않는다 (2026-12-03).
    numbers: 금액 대조 전에 양쪽 글에서 금액이 아닌 숫자(행 번호·날짜)를 지우는 함수 — 정기감사 자료 글용(리뷰 12-11).
    """
    usage = usage if usage is not None else Usage()
    if MOCK_MODE:
        return FixOut(steps=["(목업) 실제 서비스에서는 문서에서 고칠 문장과 고쳐 쓴 초안을 보여 줘요."]), usage
    from app.agents import claude_agents

    masked = await asyncio.to_thread(lambda: mask_text(tame(text)))
    about = mask_text(_finding_text(finding) + _others_text(others or []))
    result = await claude_agents.structured(
        system,  # 문서 검토(재정 문서)·정기감사 대비(제출 자료)가 같은 거르기를 쓴다
        prompts.FIX_USER.format(finding=plain(about), text=plain(masked[:MAX_FIX_TEXT])),
        _Fix,
        max_tokens=FIX_TOKENS,
        on_usage=usage.add,
        timeout=FIX_TIMEOUT,
    )

    def check() -> FixOut:
        allowed = _amounts(numbers(about)) | _amounts(numbers(masked)) | _doc_amounts(doc.model_dump())
        # 길면 자르지 않고 버린다 — '1,500,000원'이 '1,500'에서 잘려 다른 금액이 되지 않게
        quote, revised = result.quote.strip(), result.revised.strip()
        if quote and (len(quote) > 200 or not _in_document(quote, _squash_text(masked))):
            quote = revised = ""  # 문서에 없는 구절을 고친 글은 어디를 고치라는 건지 알 수 없다
        if revised and (len(revised) > 400 or _new_number(numbers(revised), allowed) or _squash_text(revised) == _squash_text(quote)):
            revised = ""
        steps = [s for s in (x.strip() for x in result.steps[:3]) if s and len(s) <= 200 and not _new_number(numbers(s), allowed)]
        return FixOut(quote=mask_text(quote), revised=mask_text(revised), steps=[mask_text(s) for s in steps])

    return await asyncio.to_thread(check), usage
