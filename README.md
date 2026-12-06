# 차차스터디 (ChaCha Study)

> 강의자료 PDF·PPT를 올리면 요약, 시험 포인트, 퀴즈, 플래시카드, 마인드맵, 출처 페이지를 짚어 주는 AI 튜터까지 —
> 충남대 학생이 **본인 학교 AI API 키(BYOK)** 로 별도 구독 없이 쓰는 학습 도구.

**서비스** https://chachastudy.vercel.app  ·  **데모 영상** _(추가 예정)_

---

## 주요 기능

| 기능 | 설명 |
|---|---|
| 페이지별 요약 | 10페이지 단위로 누적 생성. 글자가 없는 스캔본 PDF는 페이지를 이미지로 렌더링해 Vision 모델로 요약 |
| 시험 포인트 · 핵심 개념 | 출제 가능성이 높은 내용 정리 |
| 퀴즈 · 플래시카드 | 페이지 범위를 지정해 세트 단위로 생성·보관 |
| 마인드맵 | 개념 중심 계층 구조. "시험 범위 위주로" 같은 요청과 상세도·언어 지정 가능 |
| **AI 튜터** | 강의자료 근거로 답하고 `(p.12)`처럼 출처 페이지 표시 → 클릭하면 PDF가 그 페이지로 이동. 답변 스트리밍 |
| 페이지별 메모 | 필기 / 핵심 / 질문 / 시험 태그(코넬 노트 구조), 미해결 질문 모아보기, 마크다운 복사 |
| 작업 화면 | PDF 원본 뷰어와 학습 패널을 나란히, 경계를 끌어 크기 조절 |

## 기술 스택

| 영역 | 사용 | 고른 이유 |
|---|---|---|
| 프레임워크 | **Next.js 16** (App Router, Route Handlers), React 19, TypeScript | 화면과 API를 한 저장소·한 배포로. 학생 1인 개발에 서버를 따로 운영할 이유가 없음 |
| 배포 | **Vercel** (서버리스 함수, Cron) | 트래픽이 시험기간에 몰리고 평소엔 거의 없음 → 상시 서버보다 서버리스가 맞음 |
| DB · 파일 | **Supabase** (Postgres, pgvector, Storage) | 관계형 데이터 + 벡터 검색 + 파일 저장을 한 곳에서 |
| AI | 충남대 AI 게이트웨이 (OpenAI 호환) — Claude Sonnet/Haiku, qwen 임베딩 | 학생이 이미 가진 키(월 크레딧)를 그대로 사용 → 운영 비용 0 |
| 파싱 | unpdf (PDF 텍스트), mupdf (스캔본 페이지 렌더링), jszip (PPTX) | 서버리스에서 네이티브 바이너리 없이 동작 |
| 상태 | TanStack Query, Tailwind CSS 4 | |

### BYOK(Bring Your Own Key)라서 생긴 설계
- **로그인이 없다.** 학생은 학교 AI 키만 입력한다. 서버는 키를 저장하지 않고 요청마다 헤더로 받아 게이트웨이에 전달한다.
- **그럼 "같은 사람"은 어떻게 알아보나** → 브라우저 기기 ID를 identity 앵커로, API 키는 credential로 분리했다.
  키를 재발급해도 문서가 유지된다. 6번 갈아엎은 과정은 [ADR-001](docs/adr-001-user-identity.md).
- **AI 비용이 학생 크레딧에서 나간다** → 튜터 임베딩·Wiki 같은 작업을 업로드 시 일괄 생성하지 않고, 필요할 때 만든다.

## 아키텍처

```
브라우저 ──(X-AI-Api-Key, X-Device-Id)──▶ Next.js Route Handlers (Vercel)
   │                                         │        │
   │ 파일은 서버를 거치지 않고 직접 업로드          │        └──▶ 충남대 AI 게이트웨이 (LLM · 임베딩)
   ▼                                         ▼
Supabase Storage ◀──── 다운로드·파싱 ──── Supabase Postgres (documents, generated_contents,
                                                   quiz_sets, document_chunks[pgvector], ...)
```

### 업로드 · 추출 흐름
1. `POST /api/documents/signed-url` — 서명된 업로드 URL 발급 (최대 50MB)
2. 브라우저가 Supabase Storage에 **직접** 업로드 — Vercel 함수 요청 본문 한도(4.5MB)를 우회
3. `POST /api/documents/process` — 서버가 파일을 내려받아 페이지별 텍스트 추출 → `documents`에 저장
4. 요약·퀴즈 등은 사용자가 탭을 열 때 생성하고 `generated_contents`에 캐시
5. 원본 파일은 Vercel Cron이 매일 정리 (기본 보존 7일, 추출 텍스트·학습 결과는 유지)

### AI 튜터 검색 구조 ([ADR-002](docs/adr-002-rag-pipeline.md))
- **문서 ≤ 4만 자** — 원문 전체를 `[p.N]` 표시와 함께 컨텍스트로. 검색 단계가 없어 엉뚱한 페이지를 고를 일이 없다.
- **문서 > 4만 자** — 첫 질문 때 페이지 단위로 임베딩해 pgvector에 저장, 이후 의미 검색. 실패하면 키워드 + 요약 키워드로 보완.
- 임베딩 모델은 직접 비교해 골랐다: 영어 슬라이드 ↔ 한국어 질문 유사도 `text-embedding-3-small` 0.18 vs **`qwen3.7-text-embedding` 0.85**.
- 답변은 NDJSON으로 스트리밍 — 첫 글자까지 1~3초 (이전: 완료까지 14초 대기).

## 설계 기록 (ADR)
- [ADR-001 · 사용자 식별 구조 변천사](docs/adr-001-user-identity.md) — Supabase Auth → 키 해시 → users/키 분리 → 기기 ID 앵커
- [ADR-002 · AI 튜터 검색 구조 변천사](docs/adr-002-rag-pipeline.md) — RAG → Wiki → 문서 크기별 하이브리드, 요약 Map-Reduce, Vision fallback

## 로컬 실행

**필요:** Node.js 22+, Supabase 프로젝트, 충남대 AI API 키

```bash
cd frontend
cp .env.local.example .env.local   # Supabase URL·키, 게이트웨이 주소 입력
npm install
npm run dev                         # http://localhost:3000
```

**DB 준비:** 새 Supabase 프로젝트의 SQL Editor에서 [`scripts/setup_fresh_supabase.sql`](scripts/setup_fresh_supabase.sql)을 실행한다.
이미 운영 중인 DB는 [`supabase/migrations/`](supabase/migrations)의 번호 순서대로 적용한다.

**AI 키:** 앱의 설정 화면에서 본인 키를 입력한다 (브라우저에만 저장, 서버 환경변수 아님).

| 환경변수 | 설명 |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase 프로젝트 |
| `SUPABASE_SERVICE_ROLE_KEY` | 서버 전용 (클라이언트 노출 금지) |
| `AI_BASE_URL` | AI 게이트웨이 주소 (OpenAI 호환) |
| `CRON_SECRET`, `STORAGE_RETENTION_DAYS` | 원본 파일 정리 Cron 인증·보존 기간 |
| `AI_SMART_MODEL`, `AI_FAST_MODEL`, `AI_TUTOR_MODEL`, `AI_EMBEDDING_MODEL` | (선택) 모델 교체 — 게이트웨이 모델 목록이 바뀌어도 재배포 없이 대응 |

## 디렉터리

```
frontend/                Next.js 앱 (현재 서비스 전체)
  src/app/api/           Route Handlers — documents/*, ai/[documentId]/*, cron/*
  src/lib/ai/            게이트웨이 클라이언트, 모델 설정, 튜터 컨텍스트 구성
  src/lib/parser/        PDF·PPTX 텍스트 추출
  src/components/study/  학습 탭 (요약·퀴즈·마인드맵·튜터·메모 …)
supabase/migrations/     DB 마이그레이션 (번호 순)
docs/                    ADR
backend/, nginx/, docker-compose*.yml
                         v1 (Spring Boot + EC2) — Next.js 풀스택으로 옮기기 전 구조. 현재 서비스에는 쓰지 않음
```
