<div align="center">

# 🏛️ 학생회 업무 AI

**규정 질문부터 예산 문서 검토 · 사업계획서 · 공문 · 법령 확인까지, 학생회 일을 한 곳에서**

인하대학교 학생회를 대상으로 실제 운영 중인 업무 플랫폼입니다. 기획부터 운영까지 혼자 맡고 있습니다.

🔗 **[서비스 바로 가기](https://app.inhacouncil.com)** · [릴리스 노트](https://github.com/Patrick-SCH03/Student-Council_AI_Agent/releases)

[![CI](https://github.com/Patrick-SCH03/Student-Council_AI_Agent/actions/workflows/ci.yml/badge.svg)](https://github.com/Patrick-SCH03/Student-Council_AI_Agent/actions/workflows/ci.yml)
![Claude Haiku 5.5](https://img.shields.io/badge/Claude-Haiku_5.5-D97757?logo=anthropic&logoColor=white)
![LangGraph](https://img.shields.io/badge/LangGraph-멀티에이전트-1C3C3C?logo=langchain&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-Python_3.12-009688?logo=fastapi&logoColor=white)
![Next.js 16](https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs)

<img src=".github/assets/answer.webp" width="760" alt="규정 질문 답변: 결론, 근거 조항, 해야 할 일">

</div>

---

## 📌 한눈에

| | |
|---|---|
| **문⁠제** | 규정은 회칙 · 세칙 여러 건에 흩어져 있고, 계산 실수와 절차 누락이 감사 처분으로 돌아옵니다 |
| **해⁠결** | 규정은 **조항 출처와 함께** 답하고, 금액 · 합계 · 날짜는 **코드가 다시 계산**하며, 법령은 **법제처 원문과 대조한 조문만** 씁니다 |
| **기⁠능** | 규정 질문(익명) · 문서 검토 · 사업계획서 작성 · 행정 서식 작성 · 정기감사 대비 · 관계 법령 점검 |
| **결⁠과** | 평가셋 67/67 · 검색 평가 68/68 · 질문당 약 $0.005 · 평균 응답 약 10초 |

## 🧩 구조

```mermaid
flowchart LR
  Q[규정 질문] --> RAG[분류 · 검색<br/>검토 ‖ 감사<br/>종합] --> ANS[결론<br/>근거 조항<br/>해야 할 일]
  DOC[예산 · 정산<br/>문서] --> TOOL[격리 읽기<br/>모델 추출<br/>코드 계산] --> CHK[점검 결과<br/>고치는 방법]
  LQ[법령 질문] --> MCP[Claude MCP<br/>법제처 조문<br/>대조] --> ANS
  IDX[(규정 · 감사<br/>보고서 색인)] --> RAG & TOOL
```

### 인프라

```mermaid
flowchart LR
  U([브라우저]) -->|정적 화면| V[Vercel<br/>Next.js]
  U -->|질문 · 파일<br/>SSE 스트리밍| R
  subgraph R[Railway 컨테이너]
    API[FastAPI<br/>LangGraph] --> W[파일 읽기<br/>격리 프로세스]
    API --> D[(볼륨<br/>SQLite · Chroma)]
  end
  API -->|질문 · 근거 조항| C[Claude API]
  API --> G[Gemini 임베딩]
  C --> L[법제처 법령 MCP]
  API -->|인용 조문 대조| L
  GH[GitHub Actions] -->|테스트 · 이미지<br/>기동 확인 뒤 배포| R
  GH -.->|매일 취약점 점검| GH
```

- **화면은 정적 파일**이고 브라우저가 API를 직접 부릅니다. 답변 스트리밍이 중간 서버의 시간 제한에 걸리지 않습니다.
- `main`에 올리면 테스트와 **배포할 컨테이너를 실제로 켜 보는 검사**를 통과한 뒤 양쪽이 자동 배포되고, 상태 확인에 실패하면 이전 버전이 남습니다.
- 검색 임베딩이 막히면 **키워드 검색으로 이어서 답하고**, 최근 질문이 잇달아 실패하면 상태 확인 주소(`/api/health`)에 표시합니다.

## ✨ 기능

**규정 질문** — 규정 검토 · 감사 기록 두 에이전트가 동시에 근거를 읽고 하나의 답으로 묶어 스트리밍합니다. 키워드 + 벡터 하이브리드 검색, 감사보고서 인용 그래프, 꼬리 질문 재작성(최근 6턴)을 씁니다.

<p align="center">
  <img src=".github/assets/review.webp" width="49%" alt="문서 검토 결과: 지출 합계와 차액 계산 오류">
  <img src=".github/assets/write.webp" width="49%" alt="행정 서식 작성: 지급 확인서 검산과 미리보기">
</p>

**문서 검토** — 모델은 표를 읽기만 하고 **합계 · 차액 · 예비비 · 날짜는 코드가 계산**합니다. 점검 사항마다 고쳐 쓴 초안을 주되, 원문에 없는 구절이나 금액은 서버가 버립니다.

**사업계획서 · 행정 서식** — 실제 총회 자료의 양식대로 Word · 엑셀을 **사용자 브라우저에서** 만듭니다. 금액 · 일정은 코드가 계산합니다.

<p align="center"><img src=".github/assets/checklist.webp" width="820" alt="관계 법령 점검: 강사 사례금·대회 상금 점검표"></p>

**관계 법령 점검** — 주제 · 사업별 점검표에 법제처 원문을 확인한 조문만 싣고, 추가 질문의 인용 조문은 원문과 다시 대조해 없는 것은 지웁니다.

<p align="center"><img src=".github/assets/audit.webp" width="760" alt="정기감사 대비: 제출 자료 12칸"></p>

**정기감사 대비** — 제출 자료 12칸에 파일 · 폴더 · zip을 넣으면 빠진 자료와 양식 · 정산서 문제를 알려 주고, 고친 Word · 엑셀과 제출용 zip을 만듭니다.

## 🔒 개인정보 · 보안

- 이름 · 전화 · 계좌 · 주민등록번호 · 학번은 **모델에 보내기 전과 저장하기 전에 코드로** 가립니다.
- 올린 파일은 시간 · 메모리 상한이 걸린 별도 프로세스에서 읽고 원본은 저장하지 않습니다.
- 하루 한도 · 동시 실행 제한 · 전체 비용 상한, 의존성 해시 고정과 매일 취약점 점검을 둡니다.

## ✅ 검증

| | |
|---|---|
| **평⁠가⁠셋** | 실제 질문 기반 67건 — 키워드 · 근거 문서 · 위험도 · 문체 검사, 67/67 |
| **검⁠색** | 68건 적중 68/68 (실제 색인, 모델 호출 없이) |
| **대⁠화** | 꼬리 질문 대화 44턴 44/44 |
| **테⁠스⁠트** | 서버 회귀 187건 · 웹 단위 75건, API 키 없이 CI에서 실행 |

## 📄 주의

- 업무를 돕는 **참고 도구**이며, 공식 해석이나 법률 자문을 대신하지 않습니다.
- 학교 마크와 규정 · 감사보고서는 사용 허락을 받아 쓰며, 원문은 저장소에 넣지 않습니다.
