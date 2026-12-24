"""LangGraph 1.0 멀티에이전트 파이프라인.

구조:
    router ─┬─(regulation)─> retrieve ─┬─> reviewer ─┐
            │                          └─> auditor  ─┴─> coordinator ─> END
            └─(general)───> general ─────────────────────────────────> END
    (reviewer/auditor 병렬 실행, 검색은 retrieve에서 한 번만)

모든 LLM 단계는 Claude(app/agents/claude_agents.py)가 맡는다. 라우팅과 각 에이전트의 판정은
구조화 출력으로 받아 위험도를 코드에서 계산한다. MOCK_MODE에서는 LLM 호출 없이 고정 응답으로
전체 플로우를 검증할 수 있다.
"""

import asyncio
import operator
import os
import re
import unicodedata
from typing import Annotated, TypedDict

from langgraph.graph import END, StateGraph

from app.agents import advice, claude_agents, prompts
from app.agents.polish import polish, polish_text
from app.agents.schemas import (
    AuditorResult,
    Citation,
    QuestionType,
    ReviewerResult,
    RiskLevel,
    RouteDecision,
)
from app.config import MOCK_MODE
from app.privacy import brief, find_private_name, hide_student_ids, mask_text
from app.prompt_text import plain as _plain
from app.rag import citation_graph, guides, store

# 코퍼스가 커지면서 상위 5개로는 규정 조항이 감사보고서에 밀려나므로,
# 유형별로 나눠 충분히 확보한다.
K_REGULATION = 6  # 회칙·세칙
K_AUDIT = 5  # 감사보고서(선례)
# 감사 에이전트는 감사보고서가 주 근거이고 규정은 판단 기준으로만 참고하므로
# 규정 컨텍스트를 검토 에이전트보다 좁게 준다 (토큰 절감).
K_AUDITOR_REGULATION = 3
# 인접 청크는 상위 몇 건만 확장한다. 하위 순위까지 늘리면 토큰만 불어난다.
NEIGHBOR_TOP_N = 3


class AgentState(TypedDict, total=False):
    query: str
    # 이전 대화 [{"question": ..., "answer": ...}] — 후속 질문 맥락 유지용
    history: list[dict]
    # 대화 맥락을 반영해 독립적으로 재작성된 질의 (검색·분석에 사용)
    standalone_query: str
    route: str
    # 입구에서 거절한 사유 (예: private_name). general 노드가 안내문을 고를 때 쓴다
    guard: str
    # 판례 집계형 질문 여부 (라우터 판별) — 인용 그래프 확장 게이트
    needs_precedents: bool
    # 물음 없는 인사·감사 (라우터 판별) — 대화 중이면 '범위 밖' 대신 짧은 인사로 받는다
    small_talk: bool
    # 검색 노드가 한 번만 채우고 두 에이전트가 나눠 쓴다
    reg_hits: list[dict]
    audit_brief: list[dict]
    audit_full: list[dict]
    reviewer: ReviewerResult | None
    auditor: AuditorResult | None
    # 병렬 노드가 동시에 기록하므로 리듀서 필요
    citations: Annotated[list[Citation], operator.add]
    final_markdown: str
    # 종합 조정이 중간에 끊겨 받은 데까지만 담았다 — 캐시하지 않고 지표에 따로 남긴다
    partial: bool
    # 라우터와 나란히 원래 질문으로 미리 찾은 검색 결과 (첫 질문만, EARLY_RETRIEVE)
    early_hits: dict


def _on(name: str, default: str) -> bool:
    """속도 스위치 — 호출 시점에 읽는다(A/B를 한 프로세스에서 번갈아 재야 한다). '0'이면 끔."""
    return os.getenv(name, default) != "0"


def _report_fallback(stage: str) -> None:
    """요청이 낮춘 경로로 이어졌음을 지표에 남긴다 (로그만 남기면 대시보드엔 정상으로 보인다)."""
    claude_agents._writer()({"fallback": stage})


def _name_key(name: str) -> str:
    """모델이 옮겨 적은 문서 이름을 파일 이름과 맞추는 열쇠 (공백·밑줄·낫표·확장자·가운뎃점 차이는 같은 이름)."""
    name = re.sub(r"[_「」『』]", "", unicodedata.normalize("NFC", name))
    return citation_graph.normalize_doc_name(re.sub(r"\.pdf$", "", name.strip(), flags=re.IGNORECASE))


def _cited(citations: list[Citation], hits: list[dict]) -> list[Citation]:
    """모델이 적은 인용 가운데 실제로 보여 준 문서만 남긴다 — 없는 문서가 '근거 문서'로 보이지 않게.

    운영 인용 2,495건 중 어긋난 것은 1건뿐이라(2026-12-02 실측) 정상 답변의 근거는 줄지 않는다.
    """
    names = {_name_key(h["source_file"]): h["source_file"] for h in hits}
    return [
        Citation(source_file=names[key], snippet=c.snippet) for c in citations if (key := _name_key(c.source_file)) in names
    ]


# 감사보고서 이름은 모두 학기('24-1')로 시작한다. 규정 문서 이름은 숫자로 시작하지 않는다.
_AUDIT_NAME = re.compile(r"「(\d{2}-\d[^」\n]{1,60})」")


def _display_name(source_file: str) -> str:
    return re.sub(r"\.pdf$", "", source_file, flags=re.IGNORECASE).replace("_", " ")


def _fix_audit_names(markdown: str, shown: list[dict], cited: list[Citation], history: list[dict]) -> str:
    """답변이 이번에 보여 준 적 없는 감사보고서 이름을 대면 바로잡는다.

    운영 답변 698건(2026-12-11) 중 보고서 이름 56개의 5개가 근거에 없는 이름이었고, 그중 3개는 프롬프트의 형식 예시
    「26-1 문과대학 정기감사 보고서」를 그대로 옮긴 것이었다(근거는 24-1 중앙 보고서). 인용한 감사 문서가 하나뿐이면
    그 이름으로, 아니면 '감사보고서'로 바꾼다. 앞 대화의 답에 있던 이름은 그대로 둔다(이어지는 질문이 다시 말할 수 있다).
    """
    known = {_name_key(h["source_file"]) for h in shown}
    earlier = _name_key(" ".join(h.get("answer") or "" for h in history))
    shown_audit = {_display_name(h["source_file"]) for h in shown if _AUDIT_NAME.fullmatch(f"「{_display_name(h['source_file'])}」")}
    audit_cited = {c.source_file for c in cited if _AUDIT_NAME.fullmatch(f"「{_display_name(c.source_file)}」")}
    only = _display_name(next(iter(audit_cited))) if len(audit_cited) == 1 else None

    def repl(m: re.Match) -> str:
        name = m.group(1)
        if not _AUDIT_KIND.search(name):  # '「26-1 새내기 배움터 사업안」' 같은 감사 문서 밖 이름은 건드리지 않는다
            return m.group(0)
        if _name_key(name) in known or _name_key(name) in earlier:
            return f"「{name.replace('_', ' ')}」"  # 파일 이름의 밑줄은 STYLE_RULE대로 뺀다
        # 보여 준 보고서를 조금 다르게 적었으면('24-2학기 중앙운영위원회 …') 학기·기구가 맞는 그 보고서로 돌린다.
        term, org = _term_org(name)
        same = [s for s in shown_audit if _term_org(s)[0] == term and _org_match(org, _term_org(s)[1])]
        if len(same) == 1:
            return f"「{same[0]}」"
        if any(_term_org(s)[0] == term for s in shown_audit):
            return "감사보고서"  # 그 학기 보고서는 보여 줬지만 기구가 안 맞거나 여럿 — 다른 보고서 이름으로 굳히지 않는다
        return f"「{only}」" if only else "감사보고서"

    def fill(m: re.Match) -> str:
        """프롬프트의 자리표시를 그대로 옮긴 「(학기) 중앙 정기감사 보고서」 — 보여 준 보고서 중 기구가 맞는 하나로."""
        if not re.search(r"보고서|감사\s*결과", m.group(1)):
            return m.group(0)
        org = re.split(r"[\s_]", re.sub(r"\(기구\)", "", m.group(1)).strip() + " ", maxsplit=1)[0]
        # 인용한 보고서 안에서만 고른다 — 기구가 같아도 다른 학기 보고서 이름으로 굳히면 안 된다
        same = [s for s in map(_display_name, audit_cited) if _org_match(org, _term_org(s)[1])]
        name = same[0] if len(same) == 1 else only
        return f"「{name}」" if name else "감사보고서"

    return _AUDIT_NAME.sub(repl, _AUDIT_BLANK.sub(fill, markdown))


_AUDIT_BLANK = re.compile(r"「\(학기\)([^」\n]{1,60})」")
_AUDIT_KIND = re.compile(r"감사|보고서|공고")


def _term_org(name: str) -> tuple[str, str]:
    """'24-2학기 중앙운영위원회 정기감사 보고서' → ('24-2', '중앙운영위원회')."""
    term = name[:4]
    rest = re.sub(r"^학기", "", name[4:].lstrip("_ ")).lstrip("_ ")
    return term, re.split(r"[\s_]", rest, maxsplit=1)[0]


def _org_match(a: str, b: str) -> bool:
    return bool(a and b) and (a.startswith(b) or b.startswith(a))


# 인용문(snippet)은 원문 복사가 아니라 에이전트가 실명 금지 규칙 아래에서 쓴다.
# 번호 인용으로 출력 토큰을 아끼는 방안을 시도했으나, 코드가 원문을 그대로 옮기면
# 감사보고서 곳곳(명단·의결 의견·서명)의 실명이 근거 패널에 노출된다 — 평가셋
# forbid_names 검사에 걸려 되돌렸다. 질의당 1~3원 절감과 바꿀 수 있는 위험이 아니다.
def _format_hits(hits: list[dict]) -> str:
    """검색 결과를 문서 태그로 감싼다 — Claude는 긴 근거를 XML 태그로 구분할 때 출처를 덜 섞는다.

    근거 본문은 등록 실명·전화·계좌·이메일·학번을 가린 뒤 넣는다: 모델이 실명을 아예 보지 못하면 질문에 숨긴 지시로도
    끌어낼 수 없다. 출력 마스킹만으로는 '홍-길-동' 같은 변형 표기를 막지 못한다(보안 점검 2026-12-02).
    """
    if not hits:
        return "<documents>(검색된 문서가 없습니다. 문서가 색인되어 있는지 확인이 필요합니다.)</documents>"
    body = "\n".join(
        f"<document index=\"{i}\">\n<source>{_plain(h['source_file'])}</source>\n<content>\n"
        # 검색이 붙인 안내(store._term_hits): 이게 없으면 대수가 안 적힌 처분을 말없이 빼고 답했다
        f"{'[' + _plain(h['note']) + ']' + chr(10) if h.get('note') else ''}{_plain(hide_student_ids(mask_text(h['text'])))}\n</content>\n</document>"
        for i, h in enumerate(hits, 1)
    )
    return f"<documents>\n{body}\n</documents>"


# ---------------------------------------------------------------- 노드 정의

# 한 대화에서 꼬리 질문을 길게 이어 가도 처음 주제·사실관계("MT 술값 30만원")를 놓치지 않게 최근 6턴을 받는다.
# 오래된 턴은 질문과 결론만, 최근 턴은 근거 조항까지 싣는다("그 조항은?"·"세 줄로 요약해줘"가 앞 답을 가리킨다).
# 화면(web/src/app/ask/page.tsx buildHistory)·main.py·evaluate.py --chat이 이 값을 같이 쓴다.
HISTORY_TURNS = 6
_RECENT_TURNS = 2
_RECENT_ANSWER_CHARS = 1200  # 화면이 보내는 길이와 같다 — 앞에서 자르므로 '해야 할 일'까지 닿게
_OLD_ANSWER_CHARS = 240
_OLD_QUESTION_CHARS = 300


def _conclusion(answer: str) -> str:
    """답변의 '### 결론' 본문 (없으면 앞부분). 오래된 턴은 이것만 싣는다."""
    head = (answer.split("### 결론", 1)[-1] if "### 결론" in answer else answer).strip()
    # 다음 섹션 제목 앞까지 (맨 앞이 다른 제목이면 그 섹션째로 둔다 — 빈 결론을 싣지 않게)
    return re.split(r"\n#{2,4} ", head, maxsplit=1)[0].strip()


def _format_history(history: list[dict]) -> str:
    """이전 대화를 프롬프트용 텍스트로 변환. 없으면 빈 문자열."""
    if not history:
        return ""
    recent = history[-HISTORY_TURNS:]
    lines = ["<history>"]
    for n, item in enumerate(recent, 1):
        # 이력은 클라이언트가 보내는 값이다. 거절된 이전 질문의 이름이 여기 남아 있으므로
        # 마스킹해서 넣는다 — 라우터(LLM)에도 실명이 닿지 않게.
        # 질문은 한 줄로 편다 — 줄바꿈으로 '[7] 질문:' 같은 가짜 턴을 끼우지 못하게
        question = " ".join(_plain(mask_text(item.get("question", ""))).split())
        lines.append(f"[{n}] 질문: {question[:_OLD_QUESTION_CHARS]}")
        # 자른 뒤 마스킹하면 경계에 걸친 이름·번호가 지워지지 않은 조각으로 남는다
        answer = _plain(mask_text(item.get("answer") or ""))
        if n > len(recent) - _RECENT_TURNS:
            lines.append(f"    답변: {answer[:_RECENT_ANSWER_CHARS]}")
        else:
            lines.append(f"    답변 결론: {_conclusion(answer)[:_OLD_ANSWER_CHARS]}")
    lines.append("</history>")
    return "\n".join(lines) + "\n\n"


# 검토·감사 단계는 이력 없이 독립 질의만 보므로, 꼬리 질문마다 같은 권장("공식 공지 채널에도 함께 게시")을 새로 낸다.
# 종합 단계가 그것을 옮겨 사용자가 되물어도 같은 권장이 턴마다 되풀이됐다(2026-12-13 재현). 앞 답변들의 '해야 할 일'
# 항목을 따로 뽑아 넘기고, 같은 뜻의 권고는 버리게 한다(COORDINATOR_SYSTEM).
# 그래도 effort low에서는 말만 바꿔 되풀이해, 끝난 답에서 코드로 한 번 더 거른다(advice.drop_repeated).
_ADVICE_ITEMS = 12
_ADVICE_CHARS = 160


# 앞 할 일을 다시 적어 달라는 요청이면 되풀이가 답이다 — 거르지 않는다
_RESTATE = re.compile(
    r"(?<![가-힣])표로|체크리스트|한눈에|목록으로|리스트로|뭐였|"
    r"(?:요약|정리|모아)[^?\n]{0,6}(?:줘|주세요|주실|해 ?봐|해 ?줄|해 ?주|하면)|"
    r"다시[ \t]?(?:한[ \t]?번[ \t]?)?(?:알려|말해|적어|보여|정리)|(?:하라고|해야 한다고)[ \t]?했"
)


def _history_todos(history: list[dict]) -> list[str]:
    """이력 답변들의 '### 해야 할 일' 항목 원문 (비교용 — 프롬프트·화면에 그대로 내보내지 않는다).

    화면은 답을 앞 _RECENT_ANSWER_CHARS자만 보내므로, 그 길이에 닿은 답의 마지막 항목은 잘린 조각일 수 있어 버린다.
    """
    items: list[str] = []
    for item in (history or [])[-HISTORY_TURNS:]:
        answer = item.get("answer") or ""
        items += advice.todo_items(answer, cut=len(answer) >= _RECENT_ANSWER_CHARS)
    return items


def _drop_repeated_todos(text: str, state: AgentState) -> str:
    if _RESTATE.search(state.get("query") or ""):
        return text
    text, dropped = advice.drop_repeated(text, _history_todos(state.get("history") or []))
    if dropped:
        print(f"앞 답변과 같은 할 일 {dropped}개를 뺌")  # 개수만 — 내용은 남기지 않는다
    return text


def _previous_advice(history: list[dict]) -> str:
    """이력 답변들의 '### 해야 할 일' 항목 (마스킹·구역 태그 무력화, 줄 하나씩). 없으면 빈 문자열."""
    items: list[str] = []
    for raw in _history_todos(history):
        text = " ".join(_plain(mask_text(raw)).split())[:_ADVICE_CHARS]
        if text and text not in items:
            items.append(text)
    items = items[-_ADVICE_ITEMS:]
    if not items:
        return ""
    return "<previous_advice>\n" + "\n".join(f"- {t}" for t in items) + "\n</previous_advice>\n\n"


def _broad_query(state: AgentState) -> str:
    """넓은 '할 일' 질문으로 알아본 글 (재작성한 질문이 먼저, 재작성이 말을 바꿨으면 원문). 아니면 빈 글."""
    return next((q for q in (state.get("standalone_query"), state["query"]) if q and guides.wanted_articles(q)), "")


def _articles_query(state: AgentState) -> str:
    """종합 단계에 조항 원문을 함께 줄 질문: 넓은 '할 일' 질문이거나 여러 항목을 묻는 질문. 아니면 빈 글."""
    return _broad_query(state) or next(
        (q for q in (state.get("standalone_query"), state["query"]) if q and guides.asked_articles(q)), "")


def _duty_articles(state: AgentState) -> str:
    """넓은 '할 일' 질문·여러 항목을 묻는 질문의 조항 원문. 검토·감사의 요약만 받으면 기한과 할 일, 일부 항목이 빠진다."""
    query = _articles_query(state)
    found = store.guide_articles(query) if query else []
    if not found:
        return ""
    tag = "duty_articles" if _broad_query(state) else "asked_articles"
    return f"<{tag}>\n" + "\n\n".join(
        f"[조항 {i}] 「{_plain(_display_name(d))}」\n{_plain(t)}" for i, (d, t) in enumerate(found, 1)) + f"\n</{tag}>\n\n"


def _practice(state: AgentState) -> str:
    """규정에 없는 부분을 채울 관행·실무: 넓은 '할 일' 질문이거나, 정한 조항을 찾지 못한 질문일 때.
    종합 단계에만 준다 — 관행이 위반 판정에 쓰이면 안 된다."""
    notes = guides.practice_notes(_broad_query(state))
    reviewer = state.get("reviewer")
    # 행위의 위반 여부·과거 기록을 묻는 질문에는 관행을 얹지 않는다. 화면이 보내는 이력은 앞 1,200자뿐이라 참고를 이미 줬는지
    # 알 수 없으므로, 같은 말을 턴마다 되풀이하지 않게 첫 질문에만 준다
    if (not notes and reviewer and not state.get("history") and reviewer.question_type == QuestionType.RULE
            and reviewer.risk_level == RiskLevel.LOW and guides.says_no_rule(reviewer.reasoning)):
        notes = guides.GENERAL_PRACTICE
    return "<practice>\n" + "\n".join(f"- {n}" for n in notes) + "\n</practice>\n\n" if notes else ""


_PRACTICE_SECTION = re.compile(
    r"^[ \t]{0,3}(?:#{2,4}[ \t]*(?:\*\*)?실무[ \t]?참고[^\n]*|\*\*실무[ \t]?참고:?\*\*[ \t]*:?[ \t]*)(?:\n|\Z)(.*?)"
    # 다음 제목(#·굵은 한 줄)이나 후속 질문 앞까지
    r"(?=^[ \t]{0,3}#{2,4}[ \t]|^[ \t]{0,3}\*\*[^*\n]{1,20}\*\*[ \t]*:?[ \t]*$|^[ \t]{0,3}<followups>|\Z)", re.M | re.S
)
PRACTICE_NOTICE = "규정에 정해진 의무는 아니고, 학생회에서 흔히 하는 방식입니다."


_CONCLUSION = re.compile(r"^###\s*결론[^\n]*\n(.*?)(?=^###\s|\Z)", re.M | re.S)


def _label_practice(text: str, state: AgentState) -> str:
    """'실무 참고' 칸에는 규정이 아니라는 한 줄을 늘 붙인다. 넓은 '할 일' 질문이거나 결론이 '정한 조항이 없다'일 때만
    남기고, 규정으로 답이 나온 질문이면 지운다."""
    given = bool(_practice(state))
    if given and not _broad_query(state):
        conclusion = _CONCLUSION.search(text)
        given = bool(conclusion and guides.concludes_no_rule(conclusion.group(1)))

    def repl(m: re.Match) -> str:
        body = m.group(1).replace(PRACTICE_NOTICE, "").strip()
        return f"### 실무 참고\n{PRACTICE_NOTICE}\n\n{body}\n\n" if given and body else ""

    return _PRACTICE_SECTION.sub(repl, text)


def _fallback_query(query: str, history: list[dict]) -> str:
    """라우터 재작성이 실패했을 때 판정 에이전트에 넘길 질의.

    판정 에이전트는 대화 이력을 받지 않고 이 질의만 본다. 후속 질문("증빙은 뭐가 필요해?")을
    맥락 없이 넘기면, 앞 턴에서 설명한 위반 행위가 빠진 채 '절차 문의'로 판정된다.
    직전 질문을 마스킹해 붙여 최소한의 맥락을 지킨다.
    """
    if not history:
        return query
    previous = mask_text(history[-1].get("question", "")).strip()
    return f"(이전 질문: {previous}) {query}" if previous else query


def _refuse_private_name(query: str) -> AgentState:
    return {
        "route": "general",
        "guard": "private_name",
        "standalone_query": query,
        "needs_precedents": False,
    }


async def route_node(state: AgentState) -> AgentState:
    query = state["query"]
    history = state.get("history") or []

    # 등록된 실명이 질문에 있으면 LLM을 부르지 않고 입구에서 거절한다.
    # 프롬프트 규칙·출력 마스킹은 답변 단계의 방어다. 이름으로 특정인의 처분을
    # 캐묻는 질문은 받지 않는 편이 맞고, 비용도 판단 여지도 0이다.
    #
    # 검사 범위: 현재 질문 + 이력의 '답변'. 이전 '질문'은 보지 않는다 — 거절된 턴의
    # 질문에 이름이 남아 있어, 안내대로 직책으로 고쳐 물어도 또 거절되기 때문이다.
    # 답변은 서버가 만든 것이라 실명이 있을 수 없으므로, 있으면 클라이언트가 위조한 것이다.
    # 이력의 이름이 라우터 재작성을 타고 들어오는 경로는 아래 standalone_query 검사가 막는다.
    if find_private_name(query) or any(find_private_name(h.get("answer", "")) for h in history):
        return _refuse_private_name(query)

    # 첫 질문은 재작성할 맥락이 없다 — 분류를 기다리지 않고 원래 질문으로 검색을 먼저 시작한다
    # (검색 평가셋도 원래 질문으로 잰다). 범위 밖이면 결과를 버린다(임베딩 1회, 비용 무시할 만함).
    early = asyncio.create_task(_search(query)) if not history and _on("EARLY_RETRIEVE", "1") else None
    try:
        out = await _classify(query, history)
        if early is not None and out.get("route") == "regulation":
            try:
                out["early_hits"] = await early
            except Exception as e:  # noqa: BLE001 - 미리 찾기가 실패하면 검색 노드가 다시 찾는다
                print(f"미리 검색 실패, 검색 단계에서 다시 찾음: {brief(e)}")
        return out
    finally:
        # 범위 밖·실명 거절·분류 중 취소 모두 여기서 버린다 (쓰지 않을 검색이 남지 않게)
        if early is not None:
            if not early.done():
                early.cancel()
            elif not early.cancelled() and (err := early.exception()):
                # 읽지 않은 예외는 asyncio가 원문 그대로 찍는다 — 가린 요약만 남긴다
                print(f"미리 검색 실패(쓰지 않음): {brief(err)}")


async def _classify(query: str, history: list[dict]) -> dict:
    """질문 분류 + 독립 질문 재작성 (실명 검사는 route_node 입구에서 끝났다)."""
    if MOCK_MODE:
        keywords = ("학생회", "규정", "예산", "감사", "회계", "회비", "지원금", "선거")
        text = query + " ".join(h.get("question", "") for h in history)
        route = "regulation" if any(k in text for k in keywords) else "general"
        precedents = any(k in query for k in ("사례", "판례", "처분 내역", "이력"))
        # 화면에서 대화 중 인사 처리를 키 없이 확인할 수 있게 (실제 판별은 라우터 모델)
        if re.fullmatch(r"\s*(?:고마워|감사|고맙|알겠|넵|네|안녕)[가-힣!.~ ]{0,8}", query):
            return {"route": "general", "standalone_query": query, "needs_precedents": False, "small_talk": True}
        return {"route": route, "standalone_query": query, "needs_precedents": precedents}

    user = prompts.ROUTER_USER.format(history=_format_history(history), query=_plain(query))
    try:
        # 분류 + 한 문장 재작성뿐이라 출력이 짧다 — max_tokens를 낮게 둬 지연 상한을 묶는다
        decision: RouteDecision = await claude_agents.structured(
            prompts.ROUTER_SYSTEM, user, RouteDecision, max_tokens=1024, think=_on("ROUTER_THINK", "0")
        )
    except Exception as e:  # noqa: BLE001 - 라우터 실패가 전체 응답을 막지 않도록
        # 분류가 안 되면 규정 경로로 보낸다. 규정 질문을 잘라내는 것보다
        # 범위 밖 질문에 한 번 성실히 답하는 쪽이 덜 해롭다.
        print(f"라우터 호출 실패, regulation 경로로 폴백: {brief(e)}")
        _report_fallback("router_failed")
        return {
            "route": "regulation",
            "standalone_query": _fallback_query(query, history),
            "needs_precedents": False,
        }
    route = decision.route if decision.route in ("regulation", "general") else "regulation"
    standalone = (decision.standalone_query or "").strip() or _fallback_query(query, history)
    # 재작성이 이력에서 이름을 끌어왔으면("그 사람의 처분은?" → "○○○의 처분") 여기서 막는다
    if find_private_name(standalone):
        return _refuse_private_name(query)
    return {
        "route": route,
        "standalone_query": standalone,
        "needs_precedents": bool(decision.needs_precedents),
        "small_talk": route == "general" and bool(decision.small_talk),
    }


async def _search(query: str) -> dict:
    """두 에이전트가 쓸 검색을 한 번에 수행한다 (규정·감사 선례·감사 처분 + 인접 청크).

    검토·감사 노드가 각자 돌리면 같은 질의로 같은 규정 검색을 두 번 하게 되어,
    임베딩 호출과 BM25 순회가 그대로 중복된다.

    키워드로 낮췄으면 "degraded"를 돌려주고 기록은 검색 노드가 한다 — 미리 찾은 뒤 범위 밖으로 버린
    요청이 폴백으로 잡히지 않게.
    """
    degraded = False
    # 같은 질의를 쓰는 두 검색이 각각 임베딩 API를 부르지 않도록 한 번만 임베딩한다.
    # (임베딩 호출 감소는 무료 티어 분당 쿼터 초과 확률도 함께 낮춘다)
    try:
        query_vec = await asyncio.to_thread(store.embed_query, query)
        keyword_only = False
    except Exception as e:  # noqa: BLE001 - 임베딩 장애에도 키워드 검색으로 답한다
        # 2026-10-24 임베딩 API가 막히자 답변까지 전부 실패했다. 키워드(BM25)만으로도
        # 조항 번호·용어가 맞는 근거는 찾으므로, 응답을 멈추기보다 낮춰서 이어간다.
        print(f"질의 임베딩 실패, 키워드 검색만으로 진행: {brief(e)}")
        degraded = True
        query_vec, keyword_only = None, True

    def searches(vec: list[float] | None, only_keywords: bool):
        return asyncio.gather(
            asyncio.to_thread(store.search, query, K_REGULATION, "regulation", 3, vec, only_keywords),
            # 검토 에이전트가 참고할 감사 선례 (실제 적용 사례 확인용)
            asyncio.to_thread(store.search, query, 2, "audit", 3, vec, only_keywords),
            # 접미사는 키워드 검색 쪽에만 붙는다 — 벡터는 같은 질의 임베딩을 재사용해 질의당 임베딩 호출을 1회로 묶는다
            # (무료 등급 한도(Voyage 분당 3요청 등)에서는 호출을 2회로 두면 동시 질문 하나에도 한도를 넘는다)
            asyncio.to_thread(store.search, query + store.AUDIT_SUFFIX, K_AUDIT, "audit", 3, vec, only_keywords),
        )

    try:
        reg_hits, audit_brief, audit_full = await searches(query_vec, keyword_only)
    except Exception as e:  # noqa: BLE001 - 벡터 색인이 어긋나도(차원 불일치 등) 모든 질문이 오류가 되지 않게
        if keyword_only:
            raise
        print(f"벡터 검색 실패, 키워드 검색만으로 진행: {brief(e)}")
        degraded = True
        reg_hits, audit_brief, audit_full = await searches(None, True)
    # 범위가 넓은 '무엇을 해야 하나요?'는 검색만으로 조항이 모이지 않아, 유형별 조항을 앞에 놓는다
    if pins := await asyncio.to_thread(store.guide_hits, query):
        pins = pins[:guides.pin_limit(query)]
        pinned = {(h["doc_id"], h["chunk_index"]) for h in pins}
        rest = [h for h in reg_hits if (h["doc_id"], h["chunk_index"]) not in pinned]
        # 유형을 잘못 짚었을 때도 답할 수 있게 검색 결과를 4개는 남긴다 (나머지 조항 원문은 종합 단계가 따로 받는다).
        # 하나만 앞에 놓을 때는 전체 수(K_REGULATION)가 줄지 않게 5개를 남긴다
        reg_hits = pins + rest[: K_REGULATION - min(len(pins), 2)]
    # 한 사안에 대한 처분이 여러 건이면 보고서에 연속으로 나열된다.
    # 인접 청크를 붙여야 목록 일부만 답변되는 일을 막을 수 있다.
    audit_full = await asyncio.to_thread(
        store.expand_neighbors, audit_full, 1, NEIGHBOR_TOP_N
    )
    return {"reg_hits": reg_hits, "audit_brief": audit_brief, "audit_full": audit_full, "degraded": degraded}


async def retrieve_node(state: AgentState) -> AgentState:
    # 라우터와 나란히 미리 찾았으면 그대로 쓴다 — 목록은 판례 확장이 덧붙이므로 복사해 둔다
    found = state.get("early_hits") or await _search(state.get("standalone_query") or state["query"])
    if found.get("degraded"):
        _report_fallback("retrieve")
    reg_hits, audit_brief, audit_full = list(found["reg_hits"]), list(found["audit_brief"]), list(found["audit_full"])

    # 인용 그래프 1-hop 확장 — 근거 조항의 판례를 문서 경계를 넘어 모은다.
    # 일반 질의에서도 게이트가 98% 열려 전역 상시 적용은 비용(+7원)·지연(+2초)
    # 회귀를 만들므로, 라우터가 '판례 집계형'으로 판별한 질의에만 켠다.
    # GRAPH_EXPANSION 환경변수는 강제 스위치: "1"=항상, "0"=차단(킬 스위치).
    # (호출 시점에 읽는다 — A/B 실행 중 토글할 수 있어야 한다)
    flag = os.getenv("GRAPH_EXPANSION", "")
    if flag == "1" or (flag != "0" and state.get("needs_precedents")):
        try:
            expanded = await asyncio.to_thread(citation_graph.expand, reg_hits + audit_full)
        except Exception as e:  # noqa: BLE001 - 판례 확장은 보강일 뿐, 실패해도 기본 검색으로 답한다
            print(f"인용 그래프 확장 실패, 확장 없이 진행: {brief(e)}")
            expanded = []
        for extra in expanded[len(reg_hits) + len(audit_full):]:
            (reg_hits if extra.get("doc_type") == "regulation" else audit_full).append(extra)

    return {"reg_hits": reg_hits, "audit_brief": audit_brief, "audit_full": audit_full}


def _mock_is_procedural(query: str) -> bool:
    """목업 판정: 절차를 묻는 말투면 '기준·절차'로 본다 (화면의 질문 유형 표시를 키 없이 확인하는 용도)."""
    return any(k in query for k in ("절차", "언제", "무엇", "뜻"))


def _polished(result) -> dict:
    """검토·감사 카드에 보이는 글의 명령형('~하십시오')을 고친다 — 종합 단계가 이 글을 그대로 옮겨 쓰기도 한다."""
    return {"reasoning": polish_text(result.reasoning), "recommendation": polish_text(result.recommendation)}


async def reviewer_node(state: AgentState) -> AgentState:
    query = state.get("standalone_query") or state["query"]
    # 규정 검토는 회칙·세칙이 근거이므로 규정 문서를 우선 확보하고,
    # 감사 선례도 소수 포함해 실제 적용 사례를 참고한다.
    hits = state.get("reg_hits", []) + state.get("audit_brief", [])

    if MOCK_MODE:
        await asyncio.sleep(0.8)
        procedural = _mock_is_procedural(query)
        result = ReviewerResult(
            question_type=QuestionType.RULE if procedural else QuestionType.ACTION,
            violation="위반 없음" if procedural else "위반 가능성 높음",
            risk_level=RiskLevel.LOW if procedural else RiskLevel.HIGH,
            reasoning="(목업) 「재정·회계 세칙」 제10조에 따르면 학생회비는 공식 활동 목적으로만 집행할 수 있습니다.",
            recommendation="(목업) 회식비 대신 공식 행사 운영비 항목으로 집행하시기 바랍니다.",
            citations=[
                Citation(source_file=h["source_file"], snippet=h["text"][:80]) for h in hits[:2]
            ]
            or [Citation(source_file="재정·회계 세칙(목업)", snippet="제10조 학생회비의 용도 제한")],
        )
        return {"reviewer": result, "citations": result.citations}

    user = prompts.REVIEWER_USER.format(query=_plain(query), regulations=_format_hits(hits))
    result: ReviewerResult = await claude_agents.structured(
        prompts.REVIEWER_SYSTEM, user, ReviewerResult, max_tokens=claude_agents.ANSWER_TOKENS, think=_on("ANALYSIS_THINK", "0")
    )
    result = result.model_copy(update={"citations": _cited(result.citations, hits), **_polished(result)})
    return {"reviewer": result, "citations": result.citations}


async def auditor_node(state: AgentState) -> AgentState:
    query = state.get("standalone_query") or state["query"]
    # 감사 분석은 감사보고서(선례)가 핵심이고, 판단 근거로 규정도 함께 본다.
    reg_hits = state.get("reg_hits", [])[:K_AUDITOR_REGULATION]
    audit_hits = state.get("audit_full", [])

    if MOCK_MODE:
        await asyncio.sleep(1.0)
        procedural = _mock_is_procedural(query)
        result = AuditorResult(
            compliance="준수" if procedural else "위반 가능성 높음",
            sanction_likelihood=RiskLevel.LOW if procedural else RiskLevel.HIGH,
            reasoning="(목업) 2024년 정기감사 보고서에서 유사 사례에 대한 경고 처분 기록이 확인됩니다.",
            recommendation="(목업) 집행 전 감사위원회에 사전 질의하여 서면 확인을 받으시기 바랍니다.",
            citations=[
                Citation(source_file=h["source_file"], snippet=h["text"][:80])
                for h in audit_hits[:2]
            ]
            or [Citation(source_file="정기감사 보고서(목업)", snippet="회식비 집행 관련 경고 처분 사례")],
        )
        return {"auditor": result, "citations": result.citations}

    user = prompts.AUDITOR_USER.format(
        query=_plain(query),
        regulations=_format_hits(reg_hits),
        audit_records=_format_hits(audit_hits),
    )
    result: AuditorResult = await claude_agents.structured(
        prompts.AUDITOR_SYSTEM, user, AuditorResult, max_tokens=claude_agents.ANSWER_TOKENS, think=_on("ANALYSIS_THINK", "0")
    )
    result = result.model_copy(update={"citations": _cited(result.citations, reg_hits + audit_hits), **_polished(result)})
    return {"auditor": result, "citations": result.citations}


async def coordinator_node(state: AgentState) -> AgentState:
    reviewer = state.get("reviewer")
    auditor = state.get("auditor")

    if MOCK_MODE:
        await asyncio.sleep(0.5)
        markdown = (
            "### 결론\n(목업 응답) 학생회비로 회식비를 집행할 수 없습니다. 공식 활동 목적에만 쓸 수 있습니다.\n\n"
            "### 근거 조항\n- 「재정·회계 세칙」 제10조: 학생회비는 공식 활동 목적으로만 집행합니다.\n\n"
            "### 해야 할 일\n1. 회식비 대신 공식 활동비 항목으로 집행하시기 바랍니다.\n\n"
            "> ⚠️ CLAUDE_API_KEY·GEMINI_API_KEY가 설정되지 않아 목업 모드로 동작 중입니다.\n\n"
            "<followups>\n- 공식 활동비 항목은 어떻게 인준받나요?\n- 예산 초과 시 처분 수위는 어떻게 되나요?\n- 증빙서류는 무엇을 준비해야 하나요?\n</followups>"
        )
        return {"final_markdown": markdown}

    query = state.get("standalone_query") or state["query"]
    original = mask_text(state["query"]).strip()
    user_prompt = prompts.COORDINATOR_USER.format(
        # 이어지는 질문("그래도 같은가요?")에 답하려면 앞 답변을 알아야 한다. 판정 에이전트는 재작성된
        # 독립 질의만 보지만, 최종 답변은 대화의 한 턴이라 앞 대화를 함께 넘긴다 (마스킹·최근 6턴, _format_history).
        history=_format_history(state.get("history") or []),
        previous_advice=_previous_advice(state.get("history") or []),
        practice=await asyncio.to_thread(_duty_articles, state) + _practice(state),
        # 재작성은 "그래도 같은가요?" 같은 가리킴 표현을 지우기 쉬워, 사용자가 쓴 원문을 함께 준다
        original_question=(
            f"\n<original_question>\n{_plain(original)}\n</original_question>\n" if original != query else ""
        ),
        question_type=reviewer.question_type.value if reviewer else "-",
        query=_plain(query),
        violation=_plain(reviewer.violation) if reviewer else "분석 실패",
        reviewer_risk=reviewer.risk_level.value if reviewer else "-",
        reviewer_reasoning=_plain(reviewer.reasoning) if reviewer else "-",
        reviewer_recommendation=_plain(reviewer.recommendation) if reviewer else "-",
        compliance=_plain(auditor.compliance) if auditor else "분석 실패",
        sanction_likelihood=auditor.sanction_likelihood.value if auditor else "-",
        auditor_reasoning=_plain(auditor.reasoning) if auditor else "-",
        auditor_recommendation=_plain(auditor.recommendation) if auditor else "-",
    )
    shown = state.get("reg_hits", []) + state.get("audit_brief", []) + state.get("audit_full", [])

    def finish(text: str) -> str:
        fixed = _fix_audit_names(text, shown, state.get("citations") or [], state.get("history") or [])
        fixed = _drop_repeated_todos(fixed, state)
        fixed = _label_practice(fixed, state)
        # 기록 조회가 아닌 질문의 '처분 사례는 확인되지 않았습니다'뿐인 처분 내역 섹션은 지운다. 분석 실패,
        # 라우터가 판례를 찾아야 한다고 본 질문("~로 처분받은 사례가 있나요?")이면 그 문장이 답일 수 있어 남긴다.
        record = (reviewer is None or reviewer.question_type == QuestionType.RECORD
                  or bool(state.get("needs_precedents")))
        return polish(fixed, record=record)

    try:
        markdown = await claude_agents.coordinate(prompts.COORDINATOR_SYSTEM, user_prompt)
    except claude_agents.StreamStarted as e:
        # 이미 화면에 나간 글을 지우고 다시 쓸 수는 없다. 받은 데까지에 안내를 붙여 끝내고,
        # 두 분석·근거·위험도는 그대로 결과로 보낸다 (요청 전체를 오류로 버리지 않는다).
        print(f"Claude 종합 조정이 중간에 끊김: {brief(e)}")
        # 후속 질문 블록 도중에 끊기면 닫는 태그가 없어 화면이 안내문까지 잘라 버린다 — 블록 앞에서 자른다
        body = e.partial.split("<followups>")[0].rstrip()
        return {"final_markdown": finish(body) + PARTIAL_ANSWER_NOTICE, "partial": True}
    # 스트리밍으로 이미 나간 글은 화면이 끝날 때 이 글로 바꿔 끼운다(parts.tsx) — 캐시·기록도 이 글
    final = finish(markdown)
    return {"final_markdown": final, "citations": await asyncio.to_thread(_duty_citations, state, final)}


def _duty_citations(state: AgentState, markdown: str) -> list[Citation]:
    """넓은 질문의 조항 원문은 종합 단계만 받는다 — 답이 인용한 규정이 검토·감사의 근거에 없으면 근거 목록에 더한다."""
    query = _articles_query(state)
    have = {_name_key(c.source_file) for c in state.get("citations") or []}
    answer, flat = _name_key(markdown), re.sub(r"\s+", "", markdown)
    out: list[Citation] = []
    for source, text in store.guide_articles(query) if query else []:
        key, number = _name_key(source), re.match(r"제\s*\d+\s*조(?:의\s*\d+)?", text)
        if key not in have and key in answer and number and re.sub(r"\s+", "", number.group(0)) in flat:
            have.add(key)
            snippet = re.sub(r"\s+", " ", text)
            out.append(Citation(source_file=source, snippet=snippet[:160] + ("…" if len(snippet) > 160 else "")))
    return out


PARTIAL_ANSWER_NOTICE = (
    "\n\n> 답변을 끝까지 만들지 못해 여기까지만 보여드려요. "
    "아래 규정 검토·감사 분석 내용을 참고하시고, 필요하면 다시 질문해 주세요."
)

OUT_OF_SCOPE_MESSAGE = """\
안녕하세요! 저는 **학생회 업무 AI 어시스턴트**예요.

질문하신 내용은 학생회 업무 범위를 벗어나 답변드리기 어려워요. 아래와 같은 질문을 도와드릴 수 있어요:

- 학생회비·예산 집행이 규정에 맞는지 (예: "학생회비로 회식비 사용이 가능한가요?")
- 감사 기준과 처분 가능성 (예: "예산 초과 집행 시 어떤 처분을 받나요?")
- 회칙·세칙의 절차 확인 (예: "예산 변경 시 승인 절차는 무엇인가요?")"""

SMALL_TALK_MESSAGE = "도움이 됐다면 다행이에요. 학생회 규정·재정·감사에 대해 더 궁금한 점이 있으면 이어서 물어봐 주세요."

# 대화 도중의 짧은 꼬리 질문이 범위 밖으로 분류되면(2026-12-12 "인스타 링크 걸어뒀으면 공중에 공개 맞죠?") 첫 인사부터
# 다시 하는 안내가 나가 답답함을 샀다 — 대화 중에는 인사 없이, 무엇을 붙여 다시 물으면 되는지만 알린다
FOLLOWUP_OUT_OF_SCOPE_MESSAGE = (
    "이 질문이 학생회의 어떤 일과 이어지는지 알아듣지 못했어요. 학생회 규정·재정·감사에 관한 질문이라면 "
    "어느 기구의 어떤 일인지 붙여서 다시 물어봐 주세요.\n\n"
    "- 예: \"우리 과 학생회가 모집 공고를 SNS에만 올렸는데 규정상 괜찮나요?\""
)

PERSON_QUERY_MESSAGE = """\
**개인 실명이 포함된 질문에는 답변드릴 수 없어요.**

감사보고서에 이름이 실려 있더라도, 이 서비스는 개인을 특정하는 질문에 답하지 않아요. 이름 대신 **직책이나 기구명**으로 물어봐 주세요.

- 예: "총학생회장이 받은 처분은 무엇인가요?"
- 예: "사회과학대학 학생회는 어떤 지적을 받았나요?"\n"""


async def general_node(state: AgentState) -> AgentState:
    # 도메인 전용 챗봇이므로 범위 밖 질문은 LLM 호출 없이 고정 안내문으로 응답한다.
    # (오프토픽 답변 원천 차단 + 비용 절감)
    if MOCK_MODE:
        await asyncio.sleep(0.3)
    if state.get("guard") == "private_name":
        return {"final_markdown": PERSON_QUERY_MESSAGE}
    # 대화 중 "고마워"에 '범위 밖' 안내를 내밀면 어색하다 — 이어 묻기를 권하는 한 줄로 받는다
    if state.get("history"):
        return {"final_markdown": SMALL_TALK_MESSAGE if state.get("small_talk") else FOLLOWUP_OUT_OF_SCOPE_MESSAGE}
    return {"final_markdown": OUT_OF_SCOPE_MESSAGE}


# ---------------------------------------------------------------- 그래프 구성

def _route_fanout(state: AgentState):
    if state.get("route") == "general":
        return "general"
    return "retrieve"


def build_graph():
    workflow = StateGraph(AgentState)
    workflow.add_node("router", route_node)
    workflow.add_node("retrieve", retrieve_node)
    workflow.add_node("reviewer", reviewer_node)
    workflow.add_node("auditor", auditor_node)
    workflow.add_node("coordinator", coordinator_node)
    workflow.add_node("general", general_node)

    workflow.set_entry_point("router")
    workflow.add_conditional_edges("router", _route_fanout, ["retrieve", "general"])
    # 검색 결과를 공유한 뒤 두 에이전트를 병렬 실행 (fan-out)
    workflow.add_edge("retrieve", "reviewer")
    workflow.add_edge("retrieve", "auditor")
    # reviewer와 auditor가 모두 끝나야 coordinator 실행 (join)
    workflow.add_edge(["reviewer", "auditor"], "coordinator")
    workflow.add_edge("coordinator", END)
    workflow.add_edge("general", END)
    return workflow.compile()


# 서버 기동 시 1회 컴파일해 재사용한다
graph = build_graph()
