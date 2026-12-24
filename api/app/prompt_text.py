"""프롬프트에 넣을 바깥 글 다듬기 (규정 질문·문서 검토·기획·회의록 공용)."""

import re

# 프롬프트의 구역을 나누는 태그. 질문·이력·근거·올린 문서에 같은 꼴이 들어오면 구역을 닫고 지시를 끼워 넣을 수 있다
# (보안 점검 2026-12-02). 우리 태그 이름만 바꿔서 '<표 1>' 같은 보통 글은 그대로 둔다.
_TAG = re.compile(
    r"<(?=[\s\u00ad\u200b-\u200f\u2060\ufeff]{0,32}/?[\s\u00ad\u200b-\u200f\u2060\ufeff]{0,32}(?:documents?|source|content|question|question_type|history|original_question|"
    r"regulations|audit_records|reviewer_analysis|auditor_analysis|followups|previous_advice|practice|duty_articles|asked_articles|"
    r"filename|already|request|feedback|minutes|meeting_date|finding)\b)",
    re.IGNORECASE,
)


def plain(text: str) -> str:
    """프롬프트에 넣을 바깥 글: 우리 구역 태그의 '<'를 '〈'로 바꿔 글자로만 읽히게 한다."""
    return _TAG.sub("〈", text)
