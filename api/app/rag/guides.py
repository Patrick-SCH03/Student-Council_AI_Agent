"""범위가 넓은 '무엇을 해야 하나요?' 질문에 함께 보여 줄 조항 묶음.

2026-12 운영 질문 "새로 학생회장에 임명된 이후에 해야할 게 뭐가 있을까"에 '정한 조항을 찾지 못했다'고 답했다.
해야 할 일은 여러 규정에 흩어져 있는데(사령 공개, 사무 인계, 예산안 30일 …) 질문에는 그 조항들의 낱말이 없어
검색으로는 하나도 상위에 오지 않는다. 이런 질문은 유형을 알아보고 조항을 직접 집어 준다.
조항은 색인의 본문에서 '제N조(제목)'으로 찾으므로, 규정이 개정돼 조항이 사라지면 그 조항만 빠진다.

규정에 없는 부분은 학생사회의 관행으로 채운다(사용자 요청 2026-12-22). 관행은 인하광장 학생자치기구 공고를 정리한 것과
일반적인 인수·회계 실무다. 종합 단계에만 <practice>로 주고 검토·감사 단계에는 주지 않는다 — 관행을 어겼다고
위반이나 위험으로 판정하면 안 된다. 여기에는 특정 기구·사람을 알 수 있는 내용을 적지 않는다.
"""
from __future__ import annotations

import re

_CHARTER, _COLLEGE, _COUNCIL = "중앙학생회칙", "단과대학ㆍ전공 학생자치에 관한 세칙", "총대의원회칙"
_FINANCE, _AUDIT, _ARCHIVE = "재정·회계 세칙", "감사에 관한 세칙", "기록물도서관에 관한 세칙"

# 문서 이름(일부) · 조항 머리(공백 없이)
_START = (
    (_CHARTER, "제4조(구성의공개)"),
    (_COLLEGE, "제43조(사무인계)"),
    (_FINANCE, "제20조(예산안의제출)"),
    (_FINANCE, "제31조(수입·지출방법의제한)"),
    (_COLLEGE, "제29조(예산안과사업안)"),
    (_FINANCE, "제36조의2(물품관리대장)"),
)
_START_HQ = ((_CHARTER, "제65조(인수위원회의설치)"),)  # 총학생회에만 있는 절차
_END = (
    (_COLLEGE, "제43조(사무인계)"),
    (_FINANCE, "제34조(결산의수행)"),
    (_FINANCE, "제36조의2(물품관리대장)"),
    (_ARCHIVE, "제18조(기록물의수집)"),
)
_MONEY = (
    (_FINANCE, "제31조(수입·지출방법의제한)"),
    (_FINANCE, "제32조(지출증명)"),
    (_FINANCE, "제36조의2(물품관리대장)"),
    (_FINANCE, "제20조(예산안의제출)"),
)
_EVENT = (
    (_COUNCIL, "제39조(사업안)"),
    (_COLLEGE, "제29조(예산안과사업안)"),
    (_FINANCE, "제32조(지출증명)"),
    (_FINANCE, "제31조(수입·지출방법의제한)"),
)
_AUDIT_PREP = (
    (_AUDIT, "제30조(감사자료의제출)"),
    (_FINANCE, "제32조(지출증명)"),
    (_FINANCE, "제36조의2(물품관리대장)"),
    (_AUDIT, "제28조(정기감사)"),
)

_MEETING = (
    (_COUNCIL, "제29조의2(공고)"),
    (_COUNCIL, "제65조(의사정족수)"),
    (_COUNCIL, "제36조(의안의제출)"),
    (_COUNCIL, "제39조(사업안)"),
)
_ASSEMBLY = (  # 학생총회는 대의원회의 총회와 조항이 다르다
    (_CHARTER, "제16조(학생총회의소집)"),
    (_CHARTER, "제20조(개회)"),
    (_CHARTER, "제21조(의결)"),
    (_CHARTER, "제14조(학생총회의구성)"),
)
_RECRUIT = (
    (_COLLEGE, "제47조(학생회임원의임용)"),
    (_COLLEGE, "제42조(임원에대한임면권등)"),
    (_CHARTER, "제4조(구성의공개)"),
    (_CHARTER, "제58조(임원의임면)"),
    (_COUNCIL, "제18조(집행국의구성)"),
)

# 관행·실무 (규정 조항이 아니다). 앞의 것부터 중요하다
_P_START = (
    "학기마다 사령과 조직도를 인하광장 '학생자치기구 공고' 게시판에 함께 올리는 것이 일반적이다. 3월과 9월에 가장 많이 올라오고, 임원이 바뀔 때마다 2차·3차로 이어 올린다.",
    "전임자에게서 통장·카드와 비밀번호 변경 권한, 회계 장부와 영수증철, 공용 메일·SNS·클라우드 계정, 비품 목록, 진행 중인 계약·제휴 내용을 목록으로 만들어 함께 확인하며 넘겨받는다.",
    "겨울에는 12~1월에 감사특별위원회가 꾸려지고 1~2월에 정기감사 결과가 나오는 경우가 많다. 전임 임기의 사업이 감사 대상이므로 인계받을 때 그 자료부터 챙긴다.",
    "총회는 5월과 8~11월에 몰린다. 사업계획과 예산안을 그 전에 준비해 둔다.",
)
_P_END = (
    "계정·카드·비품·계약을 목록으로 만들어 후임자와 함께 확인하고, 넘긴 날짜와 확인한 사람의 직책을 남겨 둔다.",
    "2학기 정기감사는 임기가 끝난 뒤인 1~2월에 결과가 나오는 경우가 많다. 영수증철과 사업별 자료를 후임자가 찾을 수 있게 정리하고, 임기 뒤에도 연락이 닿게 해 둔다.",
    "선거에 출마하려고 10~11월에 사퇴하는 임원이 많아 자리가 비기 쉽다. 누가 어떤 일을 이어받는지 미리 정해 둔다.",
)
_P_MONEY = (
    "지출할 때마다 날짜·사업명·금액·영수증 번호를 장부에 바로 적고, 영수증은 사진으로도 남긴다(감열지 영수증은 시간이 지나면 글자가 흐려진다).",
    "영수증은 사업별로 묶어 번호를 붙여 두면 결산과 정기감사 때 그대로 쓸 수 있다.",
    "월말마다 통장 잔액과 장부를 맞춰 보면 차액을 일찍 찾는다.",
)
_P_EVENT = (
    "보통 총회 일정을 먼저 확인하고, 사업계획·예산안 인준 → 홍보·신청 → 구매·계약 → 진행 → 정산·결과 공유 순서로 준비한다.",
    "견적은 두 곳 이상 받아 두면 단가 근거를 설명하기 쉽다.",
    "수령자 명단·행사 사진·영수증을 행사 당일에 모아 두면 정산과 감사 준비가 쉬워진다.",
)
_P_AUDIT = (
    "감사특별위원회 구성 공고는 6~7월과 12~1월에, 감사 결과 공고는 8월과 1~2월에 많이 올라온다. 구성 공고가 나오면 자료를 모으기 시작한다.",
    "자료는 보통 사업계획서·평가서, 회의록, 영수증철, 통장 내역, 공문처럼 종류별 폴더로 나누고, 영수증은 사업별로 번호를 맞춰 낸다.",
    "제출 전에 장부·통장·영수증의 금액이 서로 맞는지 먼저 대조한다.",
    "공고된 처분 사유로는 미비한 증빙·수단, 직무 태만, 인준받지 않은 사업이 많다. 자료를 내지 않아 처분받은 사례도 있다.",
)
_P_MEETING = (
    "개회 공고에 안건을 함께 적고, 총회가 끝나면 안건별 가결·부결을 적은 결과 공고를 올리는 것이 일반적이다.",
    "안건은 사업계획·예산안 심의, 임명 동의, 권한대행·직무대행 결정이 많다. 안건 자료를 미리 돌리면 회의가 짧아진다.",
    "정족수를 못 채우는 일을 막으려면 대의원 참석 여부를 하루 전까지 확인해 둔다.",
)
_P_RECRUIT = (
    "모집 공고에는 모집 부서·분야, 지원 방법(구글폼·지원서), 마감, 면접 일정, 문의처를 적는 것이 일반적이다.",
    "면접은 두 명 이상이 같은 질문과 기준으로 보고 결과를 남겨 두면 공정성을 설명하기 쉽다.",
    "임명한 뒤에는 사령과 조직도를 인하광장 '학생자치기구 공고' 게시판에 함께 올리는 경우가 많다.",
)

# 할 일을 통째로 묻는 말. '~해야 하나요?'만으로는 넓히지 않는다('공개해야 하나요?'는 한 가지를 묻는 질문)
_ASK = re.compile(
    r"뭐|뭘|무엇|무얼|할\s*일|해야\s*(?:할|하는|될|되는)\s*(?:게|거|것|건|일|업무|사항)|어떤\s*(?:일|것|거|걸|준비|업무|자료)"
    r"|챙(?:길|겨야)|체크\s*리스트|어디서부터|어떻게\s*(?:시작|준비|해야|하면)|순서|처음부터"
)
# 한 가지만 묻거나 이미 한 행동을 평가해 달라는 질문은 검색에 맡긴다
_NARROW = re.compile(
    r"증빙|영수증|처분|징계|며칠|언제(?!까지)|얼마|가능|괜찮|위반|써도|않으면|안\s*(?:하면|내면)|무슨\s*뜻|뜻이"
    r"|(?<![일게건것]이 )(?<![일게건것] )(?:뭐임|뭐야\??$)|몇\s*(?:명|개|번)|정족수"
    r"|문제(?!\s*없[이게]|네)|(?<!부터 )해도|할\s*수\s*있(?!고)|(?:어떻게|뭐가)\s*(?:돼|되)|이의\s*(?:신청|제기)|재심|적어야|공고문?에"
    # '뭐부터 해야 되나요?'·'뭐부터 하면 되나요?'는 넓은 질문이고 '회식비로 되나요?'는 아니다
    r"|(?<!하면 )(?<!하면)(?<!해야 )(?<!해야)(?<!해도 )되(?:나|는지|는\s*거)"
    r"|(?:선거|후보)\S{0,2}\s*(?:\S{1,4}\s+)?(?:준비|일정|운동|등록|출마|절차|순서|없)"
    # 이미 한 일이나 벌어진 일을 두고 묻는 말
    r"|샀|썼|옮겼|결제|현금|술|전용하|허위|늦게|모자라|부족|수의\s*계약|잠수|하다가?\s|안\s*하고|걸[리려]|달라[져지]|뭐까지"
)
_ROLE = r"(?:회장단?|임원|국장|차장|부장|총무|위원장|의장|대표|과대|집행부|집행국|학생회)"
_NEW = r"(?:임명(?!\s*(?:순서|절차))|당선|취임|선출(?!되지|이\s*안)|뽑[혔히]|맡[았게은]|됐|됬|되었|된(?!\s*경우)|되면|되고)"
# 직책과 '됐'·'맡았' 사이에는 조사와 '새로'류만 — '회장이 공석이 되면'·'임원이 휴학하게 됐는데'는 새로 맡은 게 아니다
_TOOK = rf"{_ROLE}(?:직)?(?:으로|로|이|가|에|을|를|은|는|도)?\s*(?:(?:새로|처음|이번에|막|갓|이제|정식으로|일을?)\s*)?{_NEW}"
_VACANT = re.compile(r"공석|궐위|사퇴|탄핵|휴학|대행|무효|포기|연장|출범식|인준\s*(?:순서|절차)|된\s*지|(?:안|못)\s*(?:됐|됬|되|된|뽑|선출|맡)")

_START_RE = re.compile(
    rf"{_TOOK}|{_ROLE}\S{{0,2}}\s*(?:자리\S?\s*)?(?:일하게|활동하게|맡게)\s*(?:됐|됬|되)|신임\s*{_ROLE}|새로\s*맡|(?:새|차기|내년)\s*(?:학생회|집행부|회장|임원|임기)"
    r"|임기\S{0,2}\s*(?:시작|첫)|인수\s*(?:받|위원회|준비)|인수인계\S{0,2}\s*받|당선(?:인|되|됐)"
    r"|(?:학생회(?!비)|회장|임원|총무|회계|과대)\S{0,3}\s*(?:일[은이을]?\s*)?처음"
)
_START_HQ_RE = re.compile(rf"총학\S*\s.*{_NEW}|총학\S*{_NEW}|총학.*인수")
_END_RE = re.compile(
    r"인수인계(?!\S{0,2}\s*받)|(?:업무|사무)\s*인계|임기\S{0,2}\s*(?:끝|마치|마무리|종료|만료)|(?:퇴임|퇴직|이임)"
)
_MONEY_RE = re.compile(
    r"(?:총무|회계|재정|예산)(?:부장|부|국장|국)?\S{0,2}\s*(?:(?:일|업무|담당)\S{0,2}\s*)?(?:(?:새로|처음|이번에)\s*)?"
    r"(?:맡|됐|됬|되면|되었|로서|처음|(?:인데|업무|일)?(?=\s*(?:이제\s*|일단\s*)?(?:뭐부터|무엇부터|뭘\s*해야|할\s*일)))"
)
_EVENT_RE = re.compile(
    r"(?:행사|사업|축제|체육대회|간식\s*(?:행사|나눔|드리미)|총MT|MT|엠티|새터|주점|일일호프)\S{0,2}\s*"
    r"(?:\S{1,4}\s+)?(?:준비|진행|기획|하려|가려|열려|열\s*때|할\s*때|하기\s*전|시작)"
)
_ASSEMBLY_RE = re.compile(r"학생\s*총회\S{0,2}\s*(?:\S{1,4}\s+)?(?:준비|진행|열려|열\s*때|개최|소집|하려|하기\s*전)")
_MEETING_RE = re.compile(
    r"(?:(?<!학생)(?<!학생 )(?<!개강)(?<!종강)(?<!개강 )(?<!종강 )총회|대의원회|정기회의)\S{0,2}\s*(?:\S{1,4}\s+)?"
    r"(?:준비|진행|열려|열\s*때|개최|하려면|하기\s*전)"
)
_RECRUIT_RE = re.compile(
    r"(?:임원|국원|부원|집행부|집행국|차장|국장)\S{0,2}\s*(?:\S{1,4}\s+)?(?:모집|뽑(?:으려|을\s*때|기)|채용|구성(?:하려|할\s*때))"
)
_AUDIT_RE = re.compile(r"감사\S{0,2}\s*(?:\S{1,4}\s+)?(?:준비|대비|받기\s*전|전에|오기\s*전|앞두|자료|때(?!문))")
_CENTRAL = re.compile(r"총학|총대|중앙(?!동아리)")
# 단과대학·독립학부·학과의 학생총회는 중앙학생회칙의 학생총회 조항(제14~23조)이 아니라 제92조와 각 자치회칙을 따른다
_COLLEGE_ASSEMBLY = re.compile(r"단과대|(?<!인하)대학(?!교)|학부|학과|전공|(?<![가-힣])과\s*학생|우리\s*과")
# 선거관리위원회·감사 기구의 임원은 위 묶음(학생회 운영)의 대상이 아니다
_OTHER_BODY = re.compile(r"선관위|선거관리|감사\s*(?:특별\s*)?위원|감특위|기록물\s*관리관|동아리연합회")

# 정한 조항을 찾지 못한 질문에 쓸 학생사회의 구조와 일하는 방식 (넓은 '할 일' 질문이 아닐 때)
GENERAL_PRACTICE = (
    "중앙에는 총학생회(집행)와 총대의원회(의결·감사)가 있고, 단과대학에는 학생회와 대의원회, 학과에는 학과 학생회와 학년별 급대표가 있다. 학과·단과대학 학생회의 사업과 예산은 보통 그 단과대학 대의원회가 다루고, 대의원회가 없으면 총대의원회 상임위원회가 맡는다.",
    "규정에 없는 일은 소속 기구의 자치회칙·내규와 전임자가 해 온 방식을 먼저 확인하고, 그래도 기준이 없으면 대의원회에 미리 물어 답을 글로 남겨 둔다.",
    "해석이 갈릴 수 있는 결정은 이유·날짜·참석자를 회의록에 남겨 두면 나중에 감사에서 설명하기 쉽다.",
    "되풀이되는 일은 기준을 내규나 사업계획서에 미리 적어 두면 다음 임원도 같은 방식으로 처리할 수 있다.",
)
_NO_RULE = re.compile(
    # '규정 위반은 확인되지 않습니다'는 위반이 아니라는 말이다
    r"(?:조항|규정|기준|절차|내용)(?:(?!위반|여부|예외)[^.\n]){0,32}?(?:찾지\s*못|찾을\s*수\s*없|확인되지\s*않|확인하지\s*못)"
    # '예외를 인정한 규정은 없습니다'·'…에 관한 규정은 없으므로 집행하면 안 됩니다'는 금지한다는 말이라 넣지 않는다
    r"|(?:(?<!인)정한|다룬|다루는|규정한|관한|대한)\s*(?:조항|규정|기준|절차|내용)[은이]?\s*(?:따로\s*|별도로\s*)?없(?:습니다|다)"
    r"|(?:직접|따로|명시적으로|구체적으로)\s*(?:정하지|규정하지|정해\s*두지)\s*않"
    r"|(?:규정|회칙|세칙)에(?:는)?\s*(?:따로\s*)?(?:나와|적혀|정해져)\s*있지\s*않"
)


def says_no_rule(text: str) -> bool:
    """검토 글이 '질문한 내용을 정한 조항이 없다'고 하는가."""
    return bool(_NO_RULE.search(text or ""))


def concludes_no_rule(conclusion: str) -> bool:
    """결론의 첫 문장이 그렇게 말하는가. 답을 한 뒤 덧붙인 '다만 …은 찾지 못했습니다'는 아니다."""
    first = re.split(r"(?<=[.!?])\s|\n", (conclusion or "").strip(), maxsplit=1)[0]
    return says_no_rule(first)


MAX_PINS = 6
MAX_PRACTICE = 5

_TOPICS = (
    (_AUDIT_RE, _AUDIT_PREP, _P_AUDIT),
    (_ASSEMBLY_RE, _ASSEMBLY, _P_MEETING[:1]),
    (_MEETING_RE, _MEETING, _P_MEETING),
    (_RECRUIT_RE, _RECRUIT, _P_RECRUIT),
    (_EVENT_RE, _EVENT, _P_EVENT),
    (_MONEY_RE, _MONEY, _P_MONEY),
    (_END_RE, _END, _P_END),
    (_START_HQ_RE, _START_HQ, ()),
    (_START_RE, _START, _P_START),
)


def _topics(query: str) -> list[tuple]:
    """넓은 '할 일' 질문의 유형. 여러 유형에 걸리면 위에 적힌 유형이 먼저다(총무를 새로 맡았으면 총무 일부터)."""
    if not _ASK.search(query) or _NARROW.search(query) or _OTHER_BODY.search(query):
        return []
    skip: tuple = ()
    if _VACANT.search(query):  # 자리가 비었거나 대행이면 새로 맡은 사람의 할 일이 아니다
        skip = (_START_RE, _START_HQ_RE, _MONEY_RE)
    if _COLLEGE_ASSEMBLY.search(query):
        skip += (_ASSEMBLY_RE,)
    return [t for t in _TOPICS if t[0] not in skip and t[0].search(query)]


def _applies(article: tuple[str, str], query: str) -> bool:
    """조항이 질문한 기구에 적용되는가. 기구를 안 밝혔으면 단과대학·전공 학생회로 본다(가장 많이 묻는다)."""
    doc, head = article
    if article == (_CHARTER, "제58조(임원의임면)"):  # 총학생회장의 임면권
        return "총학" in query
    if article == (_COUNCIL, "제18조(집행국의구성)"):
        return "총대" in query
    if doc == _COLLEGE:
        # 「단과대학ㆍ전공 …에 관한 세칙」은 총학생회·총대의원회에, 그중 학생회 임원 조항은 대의원회에 적용되지 않는다
        return not (_CENTRAL.search(query) or ("대의원회" in query and head.startswith(("제42조", "제47조"))))
    return True


def wanted_articles(query: str) -> tuple[tuple[str, str], ...]:
    """질문에 함께 보여 줄 (문서, 조항 머리) 목록. 넓은 질문이 아니면 빈 목록."""
    picked = [a for _, articles, _p in _topics(query) for a in articles if _applies(a, query)]
    return tuple(dict.fromkeys(picked))[:MAX_PINS]


def practice_notes(query: str) -> tuple[str, ...]:
    """규정에 없는 부분을 채울 관행·실무. 넓은 질문이 아니면 빈 목록."""
    return tuple(note for _, _a, notes in _topics(query) for note in notes)[:MAX_PRACTICE]


def _flat(text: str) -> str:
    return re.sub(r"\s+", "", text).replace("ㆍ", "·").replace("ᆞ", "·")


def pick_chunks(articles: tuple[tuple[str, str], ...], docs: list[str], metas: list[dict]) -> list[dict]:
    """조항 머리가 든 청크를 묶음의 순서대로 고른다. 두 조항이 한 청크에 있으면 한 번만."""
    if not articles:
        return []
    flats = [
        (_flat(m.get("source_file", "")), _flat(d), d, m)
        for d, m in zip(docs, metas) if m.get("doc_type") == "regulation"
    ]
    out: list[dict] = []
    seen: set[tuple] = set()
    for doc_name, head in articles:
        name, title = _flat(doc_name), _flat(head)
        for source, flat, text, meta in flats:
            if name in source and title in flat:
                key = (meta.get("doc_id"), meta.get("chunk_index"))
                if key not in seen:
                    seen.add(key)
                    out.append({
                        "text": text, "source_file": meta.get("source_file", "알 수 없음"), "doc_id": meta.get("doc_id", ""),
                        "chunk_index": meta.get("chunk_index", -1), "doc_type": "regulation",
                    })
                break
    return out


_NEXT_HEAD = re.compile(r"\n\s*제\s*\d+\s*(?:조|장|절)")
ARTICLE_CHARS = 900


def article_texts(articles: tuple[tuple[str, str], ...], docs: list[str], metas: list[dict]) -> list[tuple[str, str]]:
    """(파일 이름, 조항 본문) — 종합 단계가 할 일과 기한을 직접 읽고 적게 한다."""
    out: list[tuple[str, str]] = []
    for doc_name, head in articles:
        hits = pick_chunks(((doc_name, head),), docs, metas)
        if not hits:
            continue
        # 색인 본문은 '제4조(구성의 공개)'처럼 띄어쓰기가 있어 글자 사이 공백을 허용하고 찾는다
        found = re.search(r"\s*".join("[·ㆍᆞ]" if c == "·" else re.escape(c) for c in _flat(head)), hits[0]["text"])
        if found is None:
            continue
        end = _NEXT_HEAD.search(hits[0]["text"], found.end())
        body = hits[0]["text"][found.start():end.start() if end else None].strip()
        if len(body) > ARTICLE_CHARS:
            body = body[:ARTICLE_CHARS].rstrip() + "…"
        out.append((hits[0]["source_file"], body))
    return out
