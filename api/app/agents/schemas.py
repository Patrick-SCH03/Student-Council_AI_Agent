"""에이전트 구조화 출력 스키마.

각 에이전트가 판정을 enum 필드로 반환하고 최종 위험도는 코드에서 계산한다.
자유 텍스트를 파싱해 위험도를 매기면 표현이 조금만 바뀌어도 결과가 흔들린다.
"""

from enum import Enum

from pydantic import BaseModel, Field


class RiskLevel(str, Enum):
    LOW = "낮음"
    MEDIUM = "보통"
    HIGH = "높음"


_RISK_ORDER = {RiskLevel.LOW: 0, RiskLevel.MEDIUM: 1, RiskLevel.HIGH: 2}


class QuestionType(str, Enum):
    """판정 대상 분류 (prompts.JUDGMENT_RULE). 화면은 행위 질문에만 위험도를 보여준다."""

    ACTION = "행위"
    RULE = "기준·절차"
    RECORD = "기록 조회"


class RouteDecision(BaseModel):
    """질문이 학생회 규정/재정/감사 업무와 관련 있는지 판별하고 독립 질의로 재작성."""

    route: str = Field(description="'regulation'(학생회 규정·재정·감사 관련) 또는 'general'(그 외)")
    standalone_query: str = Field(
        default="",
        description="대화 맥락 없이도 이해 가능하도록 재작성한 질문. 맥락이 불필요하면 원래 질문 그대로",
    )
    needs_precedents: bool = Field(
        default=False,
        description="과거 감사 사례·판례·처분 이력을 '모아' 보여달라는 질문이면 true",
    )
    small_talk: bool = Field(
        default=False,
        description="물음 없이 인사·감사·맞장구만 하는 말('고마워', '알겠어', '안녕')이면 true",
    )


class Citation(BaseModel):
    source_file: str = Field(description="근거 문서 파일명")
    snippet: str = Field(description="근거가 된 규정 조항 요약 또는 인용 (한두 문장)")


class ReviewerResult(BaseModel):
    """규정 검토 에이전트의 구조화 분석 결과."""

    # 기준·절차·기록 조회 질문의 위험도는 늘 '낮음'이라 배지가 정보가 아니다 — 유형을 함께 받아 화면이 고른다.
    # 필수로 둔다: 기본값이 있으면 모델이 빠뜨려도 조용히 '행위'가 된다. 옛 저장 결과는 dict라 다시 검증하지 않고,
    # 화면이 필드가 없는 결과를 위험도 표시로 처리한다.
    question_type: QuestionType = Field(description="판정 대상 분류: '행위' | '기준·절차' | '기록 조회'")
    violation: str = Field(description="규정 위반 판단: '위반 가능성 높음' | '위반 가능성 낮음' | '위반 없음'")
    risk_level: RiskLevel = Field(description="위험도")
    reasoning: str = Field(description="판단 근거. 반드시 참고한 문서명과 조항을 명시")
    recommendation: str = Field(description="위반을 막기 위한 대안 또는 권고사항")
    citations: list[Citation] = Field(default_factory=list, description="근거로 사용한 규정 인용 목록")


class AuditorResult(BaseModel):
    """감사 에이전트의 구조화 분석 결과."""

    compliance: str = Field(description="감사 기준 준수 여부: '준수' | '위반 가능성 낮음' | '위반 가능성 높음'")
    sanction_likelihood: RiskLevel = Field(description="감사 처분 가능성 (낮음/보통/높음)")
    reasoning: str = Field(description="판단 근거. 관련 규정 조항과 과거 감사 사례를 명시")
    recommendation: str = Field(description="감사 리스크를 줄이기 위한 조치 제안")
    citations: list[Citation] = Field(default_factory=list, description="근거로 사용한 규정/감사기록 인용 목록")


def overall_risk(reviewer: ReviewerResult | None, auditor: AuditorResult | None) -> RiskLevel:
    """두 에이전트의 enum 판정 중 더 높은 쪽을 최종 위험도로 채택한다.

    과거 처분 기록을 묻는 질문(기록 조회)은 규정 검토의 판정만 쓴다 — 감사 쪽이 기록 속 처분 수위를 위험도로
    옮겨 적는 일이 잦았다(평가 notice-apl-budget-stop '보통'). 규정 검토가 기록 조회인데도 높게 봤으면(행위가 섞인
    질문) 그대로 둔다. 기준·절차 질문은 손대지 않는다 — '감사를 방해하면?'처럼 가정한 행위가 기준 질문으로 분류된다.
    """
    if reviewer and reviewer.question_type == QuestionType.RECORD:
        return reviewer.risk_level
    levels = []
    if reviewer:
        levels.append(reviewer.risk_level)
    if auditor:
        levels.append(auditor.sanction_likelihood)
    if not levels:
        return RiskLevel.LOW
    return max(levels, key=lambda lv: _RISK_ORDER[lv])
