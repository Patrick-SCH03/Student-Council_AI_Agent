"""ChromaDB 벡터 스토어 래퍼. 하이브리드 검색(BM25 + 벡터)을 담당한다.

메타데이터 키(source_file, doc_id, chunk_index, doc_type)는 이 모듈에서만
정의한다. 저장하는 쪽과 읽는 쪽이 키를 따로 쓰면 인용이 조용히 깨진다.
"""

import hashlib
import math
import re
import threading
import time
from collections import Counter

import chromadb

from app.config import (
    CHROMA_DIR,
    EMBEDDING_MODEL,
    EMBEDDING_PROVIDER,
    GEMINI_API_KEY,
    MOCK_MODE,
    VOYAGE_API_KEY,
)
from app.rag import guides

# 목업(256차원)과 실제 임베딩은 호환되지 않고, 임베딩 모델마다 벡터 공간이 달라 컬렉션 이름에 모델을 넣는다.
# 모델을 바꾸면 새 컬렉션이 비어 있으므로 문서를 다시 색인한다 (옛 컬렉션은 기동 시 정리).
COLLECTION_NAME = "regulations_mock" if MOCK_MODE else f"regulations_{EMBEDDING_MODEL}".replace(".", "-")
_EMBED_DIM = 256  # 목업 임베딩 차원

# 재진입 가능해야 한다: BM25 색인을 만드는 도중 컬렉션 접근이 다시 락을 요구한다
_lock = threading.RLock()
_client: chromadb.ClientAPI | None = None
_http: dict = {}  # base_url → httpx.Client (공급자마다 키 헤더가 달라 따로 둔다)


def _get_client() -> chromadb.ClientAPI:
    global _client
    with _lock:
        if _client is None:
            _client = chromadb.PersistentClient(path=str(CHROMA_DIR))
        return _client


def _get_collection(name: str | None = None):
    return _get_client().get_or_create_collection(
        name or COLLECTION_NAME, metadata={"hnsw:space": "cosine"}
    )


def drop_stale_collections() -> list[str]:
    """지금 쓰지 않는 실제 색인 컬렉션(옛 임베딩 모델의 벡터)을 지운다. 목업 컬렉션은 건드리지 않는다.

    임베딩 모델을 바꾸면 옛 벡터는 쓸모가 없고 디스크만 차지한다.
    """
    if MOCK_MODE:
        return []
    names = [c.name if hasattr(c, "name") else c for c in _get_client().list_collections()]
    stale = [n for n in names if n.startswith("regulations") and n != COLLECTION_NAME and "mock" not in n]
    for name in stale:
        _get_client().delete_collection(name)
    return stale


def _mock_embed(texts: list[str]) -> list[list[float]]:
    """API 키 없이 파이프라인을 검증하기 위한 결정적 해시 임베딩."""
    vectors = []
    for text in texts:
        vec = []
        for i in range(_EMBED_DIM):
            digest = hashlib.sha256(f"{i}:{text}".encode()).digest()
            vec.append(int.from_bytes(digest[:4], "big") / 2**32 - 0.5)
        norm = math.sqrt(sum(v * v for v in vec)) or 1.0
        vectors.append([v / norm for v in vec])
    return vectors


# 쿼터(429)·일시 장애 대응: 배치 + 지수 백오프 재시도
_EMBED_BATCH = 64
_EMBED_MAX_RETRIES = 5
_EMBED_BACKOFF_BASE = 20  # 초

# 처리 한도(429)에 걸리면(Voyage 무료: 분당 3요청·1만 토큰, Gemini 무료 등급) 이 프로세스는
# 저속 모드로 바꿔, 문서 임베딩을 작은 배치(글자 수 기준)로 나눠 요청 간격을 벌린다.
# (유료 등급에서는 429가 거의 나지 않아 저속 모드로 들어가지 않는다)
_THROTTLE_BATCH_CHARS = 6000  # 한국어 기준 대략 1만 토큰 아래
_THROTTLE_INTERVAL = 21.0  # 초 (분당 3요청)
_throttled = False
_last_request = 0.0


def _batches(texts: list[str]) -> list[list[str]]:
    if not _throttled:
        return [texts[i : i + _EMBED_BATCH] for i in range(0, len(texts), _EMBED_BATCH)]
    out: list[list[str]] = []
    cur: list[str] = []
    size = 0
    for t in texts:
        if cur and size + len(t) > _THROTTLE_BATCH_CHARS:
            out.append(cur)
            cur, size = [], 0
        cur.append(t)
        size += len(t)
    if cur:
        out.append(cur)
    return out


# Gemini 출력 차원. 3072(기본)·1536·768을 권장하고, 줄인 출력도 모델이 정규화해 준다.
# 1536이면 품질 차이는 작고 색인 크기·운영 이전(/api/index/import) 요청이 절반이 된다.
# 바꾸면 기존 벡터와 차원이 달라 전체 재색인이 필요하다.
GEMINI_EMBED_DIM = 1536


def _client_for(base_url: str, headers: dict):
    if base_url not in _http:
        import httpx

        _http[base_url] = httpx.Client(base_url=base_url, headers=headers, timeout=60)
    return _http[base_url]


def _gemini_embed(texts: list[str], input_type: str, title: str | None = None) -> list[list[float]]:
    """Gemini 임베딩 (공식 REST API, batchEmbedContents).

    gemini-embedding-2는 task_type 대신 본문 앞 접두어로 문서·질의를 구분한다.
    문서 접두어의 title에는 문서 이름을 넣는다 — 청크 본문에는 "총학생회 특별감사" 같은
    문서 종류·기구가 없어, 제목 없이는 그런 질문에 벡터 검색이 해당 보고서를 찾지 못했다.
    키는 URL이 아니라 헤더로 보낸다 — 프록시·접속 기록에 키가 남지 않게.
    """
    client = _client_for(
        "https://generativelanguage.googleapis.com/v1beta",
        {"x-goog-api-key": GEMINI_API_KEY or ""},
    )
    if input_type == "query":
        prefixed = [f"task: search result | query: {t}" for t in texts]
    else:
        prefixed = [f"title: {title or 'none'} | text: {t}" for t in texts]
    model = f"models/{EMBEDDING_MODEL}"
    res = client.post(f"/{model}:batchEmbedContents", json={"requests": [
        {"model": model, "content": {"parts": [{"text": t}]}, "output_dimensionality": GEMINI_EMBED_DIM}
        for t in prefixed
    ]})
    if res.status_code >= 400:
        # 응답 본문만 남긴다 — 요청 헤더(키)는 예외 문구에 싣지 않는다
        raise RuntimeError(f"Gemini 임베딩 오류 {res.status_code}: {res.text[:200]}")
    vectors = [e["values"] for e in res.json()["embeddings"]]
    # 차원 지정이 무시되면(기본 3072) 색인과 차원이 달라 Chroma 질의가 요청 전체를 실패시킨다.
    # 여기서 오류로 돌려 질의는 키워드 검색 폴백으로, 색인은 중단으로 이어지게 한다.
    if len(vectors) != len(texts) or any(len(v) != GEMINI_EMBED_DIM for v in vectors):
        raise RuntimeError(f"Gemini 임베딩 응답 형태가 다름 (기대 {len(texts)}개 × {GEMINI_EMBED_DIM}차원)")
    return vectors


def _voyage_embed(texts: list[str], input_type: str) -> list[list[float]]:
    """Voyage 임베딩 (공식 HTTP API). 문서와 질의를 input_type으로 구분해야 검색 품질이 나온다."""
    client = _client_for("https://api.voyageai.com/v1", {"Authorization": f"Bearer {VOYAGE_API_KEY}"})
    res = client.post("/embeddings", json={
        "input": texts, "model": EMBEDDING_MODEL, "input_type": input_type,
    })
    if res.status_code >= 400:
        raise RuntimeError(f"Voyage 임베딩 오류 {res.status_code}: {res.text[:200]}")
    data = sorted(res.json()["data"], key=lambda d: d["index"])
    return [d["embedding"] for d in data]


def _remote_embed(texts: list[str], input_type: str, title: str | None = None) -> list[list[float]]:
    """설정된 공급자로 임베딩한다. input_type은 'document' 또는 'query', title은 문서 이름(Gemini만 사용)."""
    if EMBEDDING_PROVIDER == "gemini":
        return _gemini_embed(texts, input_type, title)
    return _voyage_embed(texts, input_type)


def _embed(
    texts: list[str],
    *,
    max_retries: int = _EMBED_MAX_RETRIES,
    backoff_base: int = _EMBED_BACKOFF_BASE,
    input_type: str = "document",
    title: str | None = None,
) -> list[list[float]]:
    if MOCK_MODE:
        return _mock_embed(texts)
    global _throttled, _last_request
    vectors: list[list[float]] = []
    pending = list(texts)
    while pending:
        batch = _batches(pending)[0]
        for attempt in range(max_retries):
            # 저속 모드에서 문서 색인은 요청 간격을 지킨다. 질의는 기다리지 않는다 — 막히면 키워드 검색으로 간다
            if _throttled and input_type == "document":
                wait = _THROTTLE_INTERVAL - (time.time() - _last_request)
                if wait > 0:
                    time.sleep(wait)
            try:
                _last_request = time.time()
                vectors.extend(_remote_embed(batch, input_type, title))
                break
            except Exception as e:
                msg = str(e)
                if " 429" in msg and not _throttled:
                    print("임베딩 처리 한도(429) — 저속 모드로 전환 (작은 배치, 요청 간격 21초)")
                    _throttled = True
                    if input_type == "document":
                        batch = _batches(batch)[0]  # 이번 배치부터 작게 다시 나눈다
                # 쿼터 제한(429)·일시적 서버 장애(5xx)·네트워크 타임아웃은 재시도 대상
                # (httpx 타임아웃은 메시지가 "timed out"이나 빈 문자열이라 예외 종류로 본다)
                import httpx

                retryable = isinstance(e, httpx.TransportError) or any(
                    token in msg for token in (" 429", " 500", " 502", " 503", " 504")
                )
                if not retryable or attempt == max_retries - 1:
                    raise
                wait = backoff_base * (2**attempt)
                print(f"임베딩 일시 오류. {wait}초 대기 후 재시도 ({attempt + 1}/{max_retries})...")
                time.sleep(wait)
        pending = pending[len(batch):]
    return vectors


def classify_doc(source_file: str) -> str:
    """파일명으로 문서 유형 분류: 'audit'(감사보고서) 또는 'regulation'(회칙·세칙).

    감사보고서가 회칙·세칙보다 수가 많아, 유형 구분 없이 검색하면 규정 조항이
    상위 결과에서 밀려난다. 에이전트별로 적합한 유형을 검색하기 위해 구분한다.
    """
    if "보고서" in source_file or "감사결과" in source_file:
        return "audit"
    return "regulation"


def is_notice_summary(source_file: str) -> bool:
    """인하광장 감사 결과 공고를 처분 표로 옮긴 요약('…감사결과_공고요약.pdf') — 보고서 전문이 없는 단위·학기만.
    근거 칸마다 조항을 적어 인용 횟수가 부풀므로, 판례 확장에서는 보고서 전문 뒤에 둔다."""
    return "공고요약" in source_file


def doc_title(source_file: str) -> str:
    """임베딩 제목용 문서 이름: '25-2 총학생회_특별감사_보고서.pdf' → '25-2 총학생회 특별감사 보고서'."""
    name = source_file[:-4] if source_file.lower().endswith(".pdf") else source_file
    return " ".join(name.replace("_", " ").split())


def add_chunks(
    doc_id: str, source_file: str, chunks: list[str], embeddings: list[list[float]] | None = None
) -> int:
    """청크를 컬렉션에 추가하고 추가된 개수를 반환한다.

    embeddings를 주면 그대로 쓴다 — 로컬에서 만든 색인을 운영 서버로 옮길 때(/api/index/import).
    """
    if not chunks:
        return 0
    collection = _get_collection()
    if embeddings is None:
        embeddings = _embed(chunks, title=doc_title(source_file))
    elif len(embeddings) != len(chunks):
        raise ValueError("청크와 임베딩 개수가 다르다")
    doc_type = classify_doc(source_file)
    collection.add(
        ids=[f"{doc_id}:{i}" for i in range(len(chunks))],
        documents=chunks,
        embeddings=embeddings,
        metadatas=[
            {
                "doc_id": doc_id,
                "source_file": source_file,
                "chunk_index": i,
                "doc_type": doc_type,
            }
            for i in range(len(chunks))
        ],
    )
    _invalidate_bm25()  # 색인이 바뀌었으므로 키워드 역색인 재생성 필요
    return len(chunks)


# ---------------------------------------------------------------- 키워드 검색 (BM25)
# 임베딩 검색만으로는 "제32조", "비룡제" 같은 정확한 표현을 놓칠 수 있어
# 키워드 검색을 함께 돌리고 두 결과를 융합한다.

_ARTICLE_RE = re.compile(r"제\s*\d+\s*조(?:의\s*\d+)?")
_WORD_RE = re.compile(r"[가-힣]+|[a-zA-Z]+|\d+")
_BM25_K1, _BM25_B = 1.5, 0.75
_RRF_K = 60  # Reciprocal Rank Fusion 상수 (관례값)

_bm25_cache: dict | None = None


def _tokenize(text: str) -> list[str]:
    """한국어 형태소 분석기 없이 쓰는 경량 토크나이저.

    조항 표기를 하나의 토큰으로 보존하고, 한글은 2-gram을 함께 넣어
    조사·어미 변화("예산을", "예산이")를 흡수한다.
    """
    tokens = [re.sub(r"\s+", "", m) for m in _ARTICLE_RE.findall(text)]
    for word in _WORD_RE.findall(text.lower()):
        tokens.append(word)
        if len(word) > 2 and "가" <= word[0] <= "힣":
            tokens.extend(word[i : i + 2] for i in range(len(word) - 1))
    return tokens


def _build_bm25() -> dict:
    """전체 청크로 역색인을 만든다 (수백~수천 청크 규모에서 메모리 부담 없음)."""
    data = _get_collection().get(include=["documents", "metadatas"])
    docs, metas = data["documents"], data["metadatas"]
    postings: dict[str, dict[int, int]] = {}
    lengths: list[int] = []
    for idx, text in enumerate(docs):
        tokens = _tokenize(text)
        lengths.append(len(tokens) or 1)
        counts: dict[str, int] = {}
        for t in tokens:
            counts[t] = counts.get(t, 0) + 1
        for t, c in counts.items():
            postings.setdefault(t, {})[idx] = c
    return {
        "docs": docs,
        "metas": metas,
        "postings": postings,
        "lengths": lengths,
        "avgdl": (sum(lengths) / len(lengths)) if lengths else 1.0,
        "sources": {m.get("source_file", "") for m in metas},
    }


def _get_bm25() -> dict:
    global _bm25_cache
    with _lock:
        if _bm25_cache is None:
            _bm25_cache = _build_bm25()
        return _bm25_cache


def _invalidate_bm25() -> None:
    global _bm25_cache
    with _lock:
        _bm25_cache = None


# 임원이 쓰는 말 → 규정이 쓰는 말. 규정 키워드 검색에만 더한다 (2026-11-28 파일럿: '회장 개인 통장으로 참가비를 걷어도
# 되나요?'에 「재정·회계 세칙」 제31조 제2항(공금전용계좌)이 8위 안에 없었다). 규정 원문의 용어만 넣는다.
# 더한 말은 2-gram으로 쪼개지 않는다 — '증명서류'의 '서류'·'명서'가 선거 세칙을 끌어올렸다(Fable 리뷰). 감사 검색엔 쓰지 않는다
# ('계좌'·'수입'은 감사 사례에서 흔한 말이라 엉뚱한 사례가 오른다).
_TERM_MAP: list[tuple[re.Pattern, tuple[str, ...]]] = [
    (re.compile(r"(?:개인|본인|회장|임원)\s*(?:의\s*)?(?:계좌|통장|명의)"), ("공금전용계좌",)),
    (re.compile(r"영수증"), ("증명서류",)),
    # 2026-12 인하광장 공고 3,033건에서 임원들이 쓰는 줄임말·일상어 → 규정 용어 (모두 로컬 색인의 규정 청크에 있는 낱말)
    (re.compile(r"감특위"), ("감사특별위원회",)),
    (re.compile(r"과대표|학년\s*대표"), ("급대표",)),  # '반대표'는 '찬성표와 반대표'(票)와 겹쳐 뺐다
    (re.compile(r"(?:회장|의장|위원장)\S{0,2}\s*(?:대행|공석|자리가\s*비|없어|없으|사퇴|사임)"), ("권한대행", "직무대행", "궐위")),
    (re.compile(r"보궐"), ("보궐선거", "재선거")),
    (re.compile(r"봉사\s*장학|봉장"), ("봉사장학금",)),
    (re.compile(r"인사\s*공개|임명\s*공개|임명장"), ("임면", "사령")),
    (re.compile(r"(?<!구)성원(?![해하])|정족수"),("의사정족수", "의결정족수")),
    (re.compile(r"(?:자산|재정)\s*(?:공개|현황|게시)"), ("총유재산", "재정수지")),
    # 감사 결과 공고의 처분 이름(예산집행정지·견책·정직 건의) — 하나만 물어도 감사처분 세칙의 처분 조항·별표가 함께 걸리게.
    # '정직하게·정직한'(바르고 곧음)·'정직원'(정규 직원)은 넓히지 않는다
    # '어떤 처분을 받을 수 있나요?'·'처분 종류'처럼 종류를 물어도 같은 말을 더한다 — 제4조(감사 처분의 종류)가 정직·강등·
    # 예산집행정지를 함께 담아 위로 오른다(이전엔 8위 안에 없어 답이 별표의 '견책'에만 기댔다)
    # 재산·물품을 처분(매각·폐기)하는 질문, '가처분'·'행정처분'은 넓히지 않는다
    (re.compile(r"견책|정직(?![하히성한함원])|강등|해임\s*건의|(?:예산|집행)\s*정지"
                r"|^(?!.*(?:재산|자산|물품|비품|매각|폐기|가처분|행정\s*처분)).*"
                r"(?:(?:어떤|무슨)\s*(?:감사\s*)?처분|처분\S{0,2}\s*(?:종류|유형))"), ("예산집행정지", "견책", "정직", "강등")),
    # 2026-12-08 운영 질문: '과학생회 직무대행'에 답이 '과학생회가 단과대학인지 전공인지'를 되물었고, '과회장 연임'은
    # 「단과대학ㆍ전공 학생자치에 관한 세칙」 제39조(학생회장단 중임)가 8위 안에 없었다. 세칙은 '전공 학생회'라고 쓴다.
    # '=전공'은 그 낱말만 — 앞부분이 같은 '전공선관위'(선거관리위원회칙)까지 끌어오지 않게.
    # '해양과학과 학생회'(학과 이름 끝의 '과')는 실제 학과 이름이라 이미 낱말이 맞으므로 넓히지 않는다
    (re.compile(r"(?<![가-힣0-9A-Za-z])과\s*학생회(?!장|비)|(?<![가-힣0-9A-Za-z])과회(?!장)"), ("=전공",)),
    (re.compile(r"(?<![가-힣0-9A-Za-z])과\s*(?:학생)?회장"), ("=전공", "학생회장단")),
    # '집행부 임원 범위'를 세 번 고쳐 물었다 — 중앙학생회칙은 '학과의 집행기구'(제95조)라고 쓴다
    (re.compile(r"집행부\S{0,2}\s*(?:임원|범위|구성|에\s*(?:해당|포함|들어))"), ("집행기구",)),
    (re.compile(r"회장\S{0,3}\s*(?:연임|중임|재선(?![거출임])|다시\s*출마|또\s*출마)"), ("학생회장단", "연임", "중임")),
]


def _expand_terms(query: str, vocab) -> set[str]:
    """질의에 맞는 규정 용어를, 색인에 있는 그 말로 시작하는 낱말(조사 붙은 꼴 포함) 그대로 돌려준다.

    '='로 시작하는 말은 그 낱말과 똑같은 것만 더한다.
    """
    words = [w for pat, terms in _TERM_MAP if pat.search(query) for w in terms]
    exact = {w[1:] for w in words if w.startswith("=")}
    prefixes = [w for w in words if not w.startswith("=")]
    return {t for t in vocab if t in exact or any(t.startswith(w) for w in prefixes)}


_SEMESTER_RES = (
    re.compile(r"(?<!\d)(?:20)?(\d{2})\s*(?:학년도|년도?)\s*([12])\s*학기"),  # 2024학년도 1학기 · 24년 1학기
    # 24-1 · 2024-1 ('제24-1조'·'2024-1-15'·'24-1,000원'·'24-1차'·'24-2쪽'은 아니다)
    re.compile(r"(?<![\d제])(?:20)?(\d{2})-([12])(?![\d,.\-조차쪽항호번])"),
)


_UNIT_END = r"(?=[^가-힣]|$|(?:은|는|이|가|의|에|에서|에서는|을|를|도|만|과|와|으로|로)(?![가-힣]))"  # 기구 이름 뒤엔 조사만


# 단과대학·독립학부 이름. 대의원회가 없던 학기에는 중앙 감사가 함께 감사해 '중앙' 보고서에 결과가 실린다
_COLLEGE_RE = re.compile(
    r"(?<![가-힣])(?:공과|경영|경제통상|자연과학|사범|문과|사회과학|의과|간호|예술체육|미래융합|소프트웨어융합)대학" + _UNIT_END
    + r"|(?<![가-힣])(?:국제|바이오시스템융합|아태물류)학부" + _UNIT_END
)


# 줄여 부르는 이름과 보고서마다 다른 표기
_COLLEGE_ALIASES = {
    "공대": "공과대학", "경영대": "경영대학", "자연대": "자연과학대학", "자연과학대": "자연과학대학", "사범대": "사범대학",
    "사대": "사범대학", "문과대": "문과대학", "사과대": "사회과학대학", "사회과학대": "사회과학대학", "의대": "의과대학",
    "간호대": "간호대학", "예체대": "예술체육대학", "미융대": "미래융합대학", "미래융합대": "미래융합대학",
    "소융대": "소프트웨어융합대학", "소프트융합대학": "소프트웨어융합대학", "아태물류": "아태물류학부",
}
_COLLEGE_ALIAS_RE = re.compile(
    r"(?<![가-힣])(" + "|".join(sorted(_COLLEGE_ALIASES, key=len, reverse=True)) + r")" + _UNIT_END
)


def _full_college_names(text: str) -> str:
    return _COLLEGE_ALIAS_RE.sub(lambda m: _COLLEGE_ALIASES[m.group(1)], text)


def named_audit_docs(query: str, source_files) -> set[str]:
    """질문이 학기('2024학년도 1학기'·'24-1')로 가리킨 감사 문서 이름들. 기구 이름('중앙'·'문과대학')도 있으면 그 기구만.

    청크 본문에는 학기·기구가 안 적힌 경우가 많아(문서 이름에만 있음), '2024학년도 1학기 중앙 정기감사'가
    24-2·23-1 중앙 보고서에 밀리던 일(평가 audit-central-2024)을 문서 이름으로 바로잡는다. 학기가 없으면 빈 집합 —
    기구 이름만으로는 넓히지 않는다('중앙'은 '중앙운영위원회' 같은 말에도 들어 있다).
    """
    query = _full_college_names(query)
    semesters = {f"{m.group(1)}-{m.group(2)}" for pat in _SEMESTER_RES for m in pat.finditer(query)}
    if not semesters:
        return set()
    docs = {s for s in source_files if s[:4] in semesters and classify_doc(s) == "audit"}
    units = {s: re.split(r"[_ ]", s[5:], maxsplit=1)[0] for s in docs}
    # 기구 이름이 다른 말의 일부면 안 된다: '항공과대학'의 '공과대학', '중앙선거관리위원회'·'중앙운영위원회'의 '중앙'
    said = {u for u in units.values() if u and re.search(rf"(?<![가-힣]){re.escape(u)}{_UNIT_END}", query)}
    if not said and _COLLEGE_RE.search(query):
        # 결과가 그 학기 중앙 보고서에 있는데 옛 학기의 그 단과대학 보고서가 앞서던 것 (2026-12-22)
        return {s for s, u in units.items() if u == "중앙" and "정기" in s} or docs
    return {s for s, u in units.items() if u in said} if said else docs


# '제42대 총학생회'·'44대, 45대 총학'·'40대 문과대 대의원회'처럼 몇 대인지로 가리킨 기구. 앞말 없는 '제19대 학생회'는
# 어느 기구인지 몰라 보지 않는다(다른 과의 19대 보고서로 좁아졌다 — 리뷰 12-22)
_TERM_RE = re.compile(
    # 공백은 한 칸으로 줄인 글만 받는다(asked_terms) — '\s*…\s*'가 겹치면 74자에 54초가 걸렸다(재검토 12-22)
    r"(?<!\d)((?:\d{1,2}(?: ?대)? ?(?:[,·~∼및]|와|과|랑|하고|부터) ?(?:제 ?)?){0,5})(\d{1,2}) ?대 ?"
    r"(총학생회|총학(?!생)|총대의원회|총대(?![의학])|동아리연합회|동연(?![가-힣]{2})|중앙선거관리위원회|중선관위|"
    r"([가-힣]{2,12}?) ?(학생회|대의원회))(?!칙)"
)
_CENTRAL_UNITS = {"총학": "총학생회", "총대": "총대의원회", "동연": "동아리연합회", "중선관위": "중앙선거관리위원회"}
# 그 기구가 받은 처분·감사 결과를 묻는 말. 사례를 찾으려고 붙이는 말(AUDIT_SUFFIX)은 빼고 본다
_TERM_ASK = re.compile(r"처분|징계|해임|견책|집행\s*정지|감사\s*(?:결과|기록|내역|이력|보고|에서|받|지적)|지적\s*(?:받|사항)")
# '저는 45대 총학생회 국장인데 …'처럼 자기소개로만 쓴 것
_TERM_INTRO = re.compile(
    r"(?:(?!처분|징계|감사).){0,14}?(?:인데|이고|입니다|이에요|예요|이라서|라서|이라|으로서|로서)|에서 (?:(?!처분|징계|감사).){0,14}?(?:는데|은데|지만)"
)
# 이름만 쓰고 덧붙이는 말 — '45대 총학 회식비'처럼 다른 주제가 붙으면 기록을 묻는 것이 아니다
_TERM_FILLER = re.compile(r"알려|정리|요약|기록|내역|결과|보여|궁금|주세요|에 대해|[줘해요좀의은는을를이가제\s?!.,·]")
AUDIT_SUFFIX = " 감사 처분 사례"  # 감사 사례 검색어 뒤에 붙이는 말 (graph._search)


def asked_terms(query: str) -> set[tuple[int, str]]:
    """질문이 몇 대인지로 가리켜 기록을 묻는 기구들 {(42, '총학생회')}. 자기소개나 다른 것을 묻는 질문이면 빈 집합."""
    query = re.sub(r"\s+", " ", query.removesuffix(AUDIT_SUFFIX))
    found: set[tuple[int, str]] = set()
    rest, asked = query, False
    for m in _TERM_RE.finditer(query):
        if _TERM_INTRO.match(query, m.end()):
            return set()
        unit = _COLLEGE_ALIASES.get(m.group(4), m.group(4)) + m.group(5) if m.group(4) else _CENTRAL_UNITS.get(m.group(3), m.group(3))
        numbers = [int(n) for n in re.findall(r"\d+", m.group(1))] + [int(m.group(2))]
        if re.search(r"[~∼]|부터", m.group(1)) and 0 < numbers[-1] - numbers[0] <= 6:
            numbers = list(range(numbers[0], numbers[-1] + 1))
        found |= {(n, unit) for n in numbers}
        rest = rest.replace(m.group(0), "")
        # 같은 문장에서 그 이름 가까이에 처분·감사 결과를 묻는 말이 있어야 한다
        near = re.split(r"[.?!]", query[:m.start()])[-1][-12:] + "|" + re.split(r"[.?!]", query[m.end():])[0][:24]
        asked = asked or bool(_TERM_ASK.search(near))
    # 이름만 쓴 질문('제45대 총학생회', '45대 총학 알려줘')도 기록을 묻는 것으로 본다
    return found if asked or (found and not _TERM_FILLER.sub("", rest)) else set()


def _term_hits(terms: set[tuple[int, str]], fused: dict[tuple, dict], rows: list[tuple[str, dict]]) -> list[dict]:
    """그 대수의 기록을 보고서마다 돌아가며 한 조각씩. 그 대수가 적힌 보고서가 없으면 빈 목록.

    몇 대인지는 본문에만, 그것도 일부 보고서에만 적혀 있다. 단과대학·학과는 보고서끼리 대수가 어긋난 것이 있어 그 대수가 적힌
    보고서만 본다. 중앙 기구의 임기는 해마다 한 대씩 넘어가므로(총학 42대=2023 … 45대=2026),
    그 대수가 가장 많이 적힌 해의 그 기구 보고서를 모두 본다. 다른 해 보고서는 뺀다 — '총학생회'라고만 적힌 25-2 처분을
    제45대 것으로 붙인 답이 나왔다. 반대로 대수가 적힌 보고서만 보면 44대에서 그 처분이 빠진다(리뷰 12-22).
    """
    index = _get_bm25()
    flat = index.get("flat")
    if flat is None:  # 한 번만 만든다 (색인이 바뀌면 새 dict)
        flat = index["flat"] = [re.sub(r"\s+", "", d) if m.get("doc_type") == "audit" else "" for d, m in zip(index["docs"], index["metas"])]
    notes: dict[str, str] = {}  # 대수가 안 적힌 보고서 → 모델에게 보일 안내
    grade: dict[tuple, int] = {}  # 조각 → 2 대수가 적힘 · 1 기구 이름이 적힘 · 0 같은 보고서의 다른 조각
    for number, unit in terms:
        named = re.compile(rf"제?(?<!\d){number}대{re.escape(unit)}(?!칙)")
        held = [bool(named.search(t)) for t in flat]
        years = Counter(m["source_file"][:2] for m, hit in zip(index["metas"], held) if hit)
        if not years:
            continue
        year = years.most_common(1)[0][0]
        in_name = re.compile(re.escape(unit) + r"(?![장칙])")
        wrote = {m["source_file"] for m, hit in zip(index["metas"], held) if hit}
        mine = wrote if unit not in _CENTRAL_UNITS.values() else {
            m["source_file"] for m, t in zip(index["metas"], flat)
            if t and m["source_file"][:2] == year
            and (m["source_file"] in wrote or re.split(r"[_ ]", m["source_file"][5:], maxsplit=1)[0] in ("중앙", unit))
        }
        for s in mine - wrote:
            notes[s] = f"제{number}대 {unit}와 같은 해({year}년)의 보고서 — 본문에는 대수 없이 '{unit}'로만 적혀 있음"
        for m, t, hit in zip(index["metas"], flat, held):
            if t and m["source_file"] in mine:
                key = (m.get("doc_id"), m.get("chunk_index"))
                grade[key] = max(grade.get(key, 0), 2 if hit else 1 if in_name.search(t) else 0)
    by_source: dict[str, list[dict]] = {}
    order = {(m.get("doc_id"), m.get("chunk_index")): i for i, (_text, m) in enumerate(rows)}
    for text, m in zip(index["docs"], index["metas"]):
        key = (m.get("doc_id"), m.get("chunk_index"))
        if key in grade and (key in order or key in fused or grade[key]):
            score = grade[key] * 10 + fused.get(key, {}).get("score", 0.0) + 1 / (_RRF_K + order.get(key, 999))
            by_source.setdefault(m["source_file"], []).append(
                {"text": text, "meta": m, "score": score, "note": notes.get(m["source_file"], "") if grade[key] == 1 else ""})
    groups = sorted((sorted(g, key=lambda e: -e["score"]) for g in by_source.values()), key=lambda g: -g[0]["score"])
    return [g[i] for i in range(max(map(len, groups), default=0)) for g in groups if i < len(g)]


def _keyword_search(
    query: str, k: int, doc_type: str | None, sources: set[str] | None = None
) -> list[tuple[str, dict]]:
    """BM25 점수 상위 청크를 (본문, 메타) 목록으로 반환한다. sources를 주면 그 문서의 청크만.

    인덱스 번호가 아니라 본문을 돌려준다. 번호를 돌려주면 호출 측이 다시 읽는
    인덱스가 그 사이 재구축돼 다른 청크를 가리킬 수 있다 (업로드·삭제와 동시 실행).
    """
    index = _get_bm25()
    docs, postings, lengths, avgdl = (
        index["docs"], index["postings"], index["lengths"], index["avgdl"]
    )
    if not docs:
        return []

    n = len(docs)
    scores: dict[int, float] = {}
    terms = set(_tokenize(query))
    if doc_type != "audit":
        terms |= _expand_terms(query, postings)
    for term in terms:
        posting = postings.get(term)
        if not posting:
            continue
        idf = math.log((n - len(posting) + 0.5) / (len(posting) + 0.5) + 1)
        for idx, tf in posting.items():
            norm = 1 - _BM25_B + _BM25_B * lengths[idx] / avgdl
            scores[idx] = scores.get(idx, 0.0) + idf * tf * (_BM25_K1 + 1) / (
                tf + _BM25_K1 * norm
            )

    metas = index["metas"]
    if doc_type:
        scores = {i: s for i, s in scores.items() if metas[i].get("doc_type") == doc_type}
    if sources is not None:
        scores = {i: s for i, s in scores.items() if metas[i].get("source_file") in sources}
    top = sorted(scores, key=scores.get, reverse=True)[:k]
    return [(docs[i], index["metas"][i]) for i in top]


def embed_query(text: str) -> list[float]:
    """질의 임베딩 1건. 같은 질의로 여러 검색을 돌릴 때 호출 측에서 재사용한다.

    색인용 백오프(최대 450초)를 그대로 쓰면 사용자 요청이 그만큼 붙잡힌다.
    질의는 짧게 두 번만 시도하고 실패를 빨리 돌려준다.
    """
    return _embed([text], max_retries=2, backoff_base=2, input_type="query")[0]


def _vector_search(
    query: str, k: int, doc_type: str | None, embedding: list[float] | None = None
) -> list[dict]:
    collection = _get_collection()
    result = collection.query(
        query_embeddings=[embedding] if embedding is not None else _embed([query], input_type="query"),
        n_results=min(k, collection.count()),
        where={"doc_type": doc_type} if doc_type else None,
        include=["documents", "metadatas"],
    )
    return [
        {"text": t, "meta": m}
        for t, m in zip(result["documents"][0], result["metadatas"][0])
    ]


def _diversify(entries: list[dict], k: int, max_per_source: int) -> list[dict]:
    """문서별 상한을 두고 상위 k개를 고른다.

    한 문서의 인접 청크가 결과를 채우면 근거가 좁아진다. 상한을 먼저 적용해
    여러 문서를 확보하고, 남는 자리는 순위대로 채운다.
    """
    picked: list[dict] = []
    per_source: dict[str, int] = {}
    overflow: list[dict] = []

    for entry in entries:
        source = entry["meta"].get("source_file", "")
        if per_source.get(source, 0) < max_per_source:
            per_source[source] = per_source.get(source, 0) + 1
            picked.append(entry)
            if len(picked) == k:
                return picked
        else:
            overflow.append(entry)

    picked.extend(overflow[: k - len(picked)])
    return picked


def search(
    query: str,
    k: int = 5,
    doc_type: str | None = None,
    max_per_source: int = 3,
    query_embedding: list[float] | None = None,
    keyword_only: bool = False,
) -> list[dict]:
    """하이브리드 검색: 벡터 + 키워드 결과를 RRF로 융합하고 문서 편중을 완화한다.

    RRF는 두 검색의 점수 체계가 달라도 순위만으로 안전하게 합칠 수 있어,
    임베딩이 놓친 정확한 표현을 키워드 쪽이 보완한다.
    """
    collection = _get_collection()
    if collection.count() == 0:
        return []

    pool = max(k * 3, 15)  # 융합 전 후보를 넉넉히 확보
    # 임베딩 API가 막히면(쿼터·키 정지) 키워드 검색만으로 답한다 — 검색 실패가 응답 전체를 막지 않게
    vector_hits = [] if keyword_only else _vector_search(query, pool, doc_type, query_embedding)
    keyword_hits = _keyword_search(query, pool, doc_type)

    # 같은 청크를 (문서, 청크번호)로 식별해 두 결과를 합친다
    fused: dict[tuple, dict] = {}

    def _add(key: tuple, text: str, meta: dict, rank: int) -> None:
        entry = fused.setdefault(key, {"text": text, "meta": meta, "score": 0.0})
        entry["score"] += 1 / (_RRF_K + rank)

    for rank, hit in enumerate(vector_hits):
        m = hit["meta"]
        _add((m.get("doc_id"), m.get("chunk_index")), hit["text"], m, rank)

    for rank, (text, m) in enumerate(keyword_hits):
        _add((m.get("doc_id"), m.get("chunk_index")), text, m, rank)

    of_term: list[dict] = []
    terms: set[tuple[int, str]] = set()
    # 질문이 학기·기구로 가리킨 감사 문서는 그 문서 안에서 키워드 순위를 한 줄 더 매겨 RRF에 더한다
    if doc_type == "audit":
        named = named_audit_docs(query, _get_bm25().get("sources", ()))
        if not named and (terms := asked_terms(query)):
            of_term = _term_hits(terms, fused, _keyword_search(query, 200, doc_type))
        if named:
            # 중앙 보고서에 함께 실린 단과대학이면 그 이름이 든 조각이 먼저다(질문의 '감사·처분·학생회'는 모든 조각에 있다)
            college = _COLLEGE_RE.search(_full_college_names(query))
            name = college.group(0) if college and all("_중앙_" in s for s in named) else ""
            rows = _keyword_search(query, pool, doc_type, named)
            if name:
                squashed = [(r, _full_college_names(re.sub(r"\s+", "", r[0]))) for r in _keyword_search(name, 50, doc_type, named)]
                in_name = [r for r, text in squashed if name in text]
                rows, name = (in_name, name) if in_name else (rows, "")
            for rank, (text, m) in enumerate(rows):
                _add((m.get("doc_id"), m.get("chunk_index")), text, m, rank)
                if name:  # 옛 학기 그 단과대학 보고서는 벡터·키워드 두 순위를 다 받으므로 여기도 두 번 센다
                    _add((m.get("doc_id"), m.get("chunk_index")), text, m, rank)

    ranked = sorted(fused.values(), key=lambda e: e["score"], reverse=True)
    # 몇 대인지로 물은 기록은 이미 보고서마다 돌아가며 섞여 있다
    ordered = of_term[:k]
    # 적힌 조각이 한둘뿐인 단과대학·학과는 나머지를 평소 결과로 채운다. 중앙 기구는 다른 해 처분이 섞이므로 채우지 않는다
    if len(ordered) < k and not (ordered and any(unit in _CENTRAL_UNITS.values() for _n, unit in terms)):
        have = {(e["meta"].get("doc_id"), e["meta"].get("chunk_index")) for e in ordered}
        ordered += _diversify(
            [e for e in ranked if (e["meta"].get("doc_id"), e["meta"].get("chunk_index")) not in have], k - len(ordered), max_per_source
        )

    hits = []
    for entry in ordered:
        text, meta = entry["text"], entry["meta"]
        hits.append(
            {
                "text": text,
                "source_file": meta.get("source_file", "알 수 없음"),
                "doc_id": meta.get("doc_id", ""),
                "chunk_index": meta.get("chunk_index", -1),
                "doc_type": meta.get("doc_type", ""),
                **({"note": entry["note"]} if entry.get("note") else {}),
            }
        )
    return hits


def guide_hits(query: str) -> list[dict]:
    """넓은 질문('새로 회장이 됐는데 뭘 해야 해?')이나 검색이 자주 빗나가는 질문에 함께 보여 줄 조항 청크
    (아니면 빈 목록, 임베딩 호출 없음)."""
    articles = guides.wanted_articles(query) or guides.pinned_articles(query)
    if not articles:
        return []
    index = _get_bm25()
    return guides.pick_chunks(articles, index["docs"], index["metas"])


def guide_articles(query: str) -> list[tuple[str, str]]:
    """넓은 '할 일' 질문이나 여러 항목을 묻는 질문의 조항 본문 (파일 이름, 글). 아니면 빈 목록."""
    articles = guides.wanted_articles(query) or guides.asked_articles(query)
    if not articles:
        return []
    index = _get_bm25()
    return guides.article_texts(articles, index["docs"], index["metas"])


def expand_neighbors(hits: list[dict], radius: int = 1, top_n: int | None = None) -> list[dict]:
    """검색된 청크의 인접 청크를 함께 붙여 반환한다.

    감사보고서의 처분 목록처럼 하나의 열거가 청크 경계로 나뉘면, 질의어와 겹치는
    항목만 검색되고 같은 사안의 나머지가 빠진다. 순위를 다시 계산하지 않고
    근접 문맥만 보강하므로 리랭킹보다 싸다.

    top_n은 확장할 상위 건수. 하위 순위까지 늘리면 토큰만 불어난다.
    """
    if not hits or radius <= 0:
        return hits

    anchor_count = top_n if top_n else len(hits)
    present = {(h["doc_id"], h["chunk_index"]) for h in hits}
    wanted: list[tuple[str, int]] = []
    for hit in hits[:anchor_count]:
        for offset in range(-radius, radius + 1):
            key = (hit["doc_id"], hit["chunk_index"] + offset)
            if offset and key[1] >= 0 and key not in present and key not in wanted:
                wanted.append(key)
    if not wanted:
        return hits

    fetched = _get_collection().get(
        ids=[f"{doc_id}:{idx}" for doc_id, idx in wanted],
        include=["documents", "metadatas"],
    )
    neighbors = {
        (m.get("doc_id"), m.get("chunk_index")): {
            "text": t,
            "source_file": m.get("source_file", "알 수 없음"),
            "doc_id": m.get("doc_id", ""),
            "chunk_index": m.get("chunk_index", -1),
            "doc_type": m.get("doc_type", ""),
        }
        for t, m in zip(fetched["documents"], fetched["metadatas"])
    }

    # 각 청크 뒤에 그 이웃을 붙여 원문 순서에 가까운 형태로 전달한다
    expanded: list[dict] = []
    seen: set[tuple] = set()
    for position, hit in enumerate(hits):
        offsets = range(-radius, radius + 1) if position < anchor_count else (0,)
        for offset in offsets:
            key = (hit["doc_id"], hit["chunk_index"] + offset)
            entry = hit if offset == 0 else neighbors.get(key)
            if entry and key not in seen:
                seen.add(key)
                expanded.append(entry)
    return expanded


def export_doc(doc_id: str) -> tuple[list[str], list[list[float]]]:
    """한 문서의 청크·임베딩을 청크 순서대로 돌려준다 (운영 서버로 옮기는 용도)."""
    got = _get_collection().get(where={"doc_id": doc_id}, include=["documents", "metadatas", "embeddings"])
    rows = sorted(zip(got["metadatas"], got["documents"], got["embeddings"]), key=lambda r: r[0]["chunk_index"])
    return [r[1] for r in rows], [list(map(float, r[2])) for r in rows]


def delete_doc(doc_id: str) -> None:
    _get_collection().delete(where={"doc_id": doc_id})
    _invalidate_bm25()


def reset_collection() -> int:
    """현재 색인 컬렉션을 비운다 (전체 재색인 전). 지운 청크 수를 돌려준다."""
    with _lock:
        removed = _get_collection().count()
        _get_client().delete_collection(COLLECTION_NAME)
        _get_collection()
    _invalidate_bm25()
    return removed


def chunk_count() -> int:
    return _get_collection().count()
