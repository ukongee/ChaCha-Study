# ADR-002: AI 튜터 검색 구조 변천사 (RAG → Wiki → 문서 크기별 하이브리드)

> **현재 상태 (Phase 3):** 작은 문서는 원문 전체를 컨텍스트로, 큰 문서는 학교 게이트웨이 임베딩으로 검색한다.
> Phase 1(RAG)·Phase 2(Wiki)는 기록으로 남긴다. 아래 [Phase 3](#phase-3--문서-크기별-하이브리드) 참고.

## 배경

ChaCha Study는 강의자료(PDF/PPT)를 업로드하면 AI가 질문에 답해주는 AI Tutor 기능을 제공한다.
핵심 설계 문제는 **"LLM이 강의자료 전체를 컨텍스트로 받을 수 없을 때 어떻게 관련 내용만 뽑아줄 것인가"**였다.

---

## Phase 1 — 전통적 RAG 파이프라인

### 전체 흐름

```
[업로드 시]
PDF 텍스트 추출
    → 구조 기반 청킹
    → HuggingFace 임베딩
    → pgvector 저장

[질문 시]
질문 텍스트
    → 임베딩
    → pgvector 코사인 유사도 top-15 (1단계)
    → bge-reranker top-5 (2단계)
    → LLM 컨텍스트로 전달
    → 응답 생성
```

---

## 청킹 전략: 구조 기반 (chunker.ts)

### 고정 크기 청킹을 선택하지 않은 이유

고정 크기 청킹(예: 512토큰마다 분할)은 구현이 단순하지만 **문단/섹션 경계를 무시한다**.
강의자료에서는 "운영체제의 정의"와 "스케줄링 알고리즘" 같은 서로 다른 개념이 같은 청크에 묶일 수 있고,
이 경우 두 주제 모두 검색 품질이 떨어진다.

선택한 방식: **섹션 제목 경계에서 분할 + 섹션 제목을 청크 내용에 포함**

### 섹션 제목 감지 패턴

```typescript
const patterns = [
  /^\d+[\.\)]\s+\S/,           // "1. 제목", "1) 제목"
  /^[IVXLC]+\.\s+\S/i,         // "I. 제목"
  /^#{1,3}\s+\S/,              // "# 제목", "## 제목"
  /^(Chapter|Section|Part)\s+/i,
  /^제\s*\d+\s*(장|절|부)/,    // "제1장", "제1절"
  /^[가-힣]{1,10}\s*:$/,       // "개요:", "정의:"
];
// 추가 조건: 60자 미만 + 패턴 매칭 OR 전체 대문자
```

### 섹션 제목을 청크 본문에 포함하는 이유

```typescript
chunks.push({
  content: `[${currentSection}]\n${content}`,  // 제목 prefix 포함
  ...
});
```

임베딩은 전체 텍스트의 의미를 압축한다.
"스케줄링"이라는 단어만 있는 청크보다 `[운영체제 스케줄링]\n스케줄링이란...`처럼
섹션 제목이 포함된 청크가 관련 질문에 더 높은 유사도를 가진다.
검색 시 섹션 컨텍스트가 자동으로 임베딩에 반영된다.

### 토큰 수 추정

```typescript
function estimateTokens(text: string): number {
  const korean = (text.match(/[가-힣]/g) || []).length;
  const others = text.length - korean;
  return Math.ceil(korean / 3 + others / 4);
  // 한글: 1자 ≈ 1/3 토큰 (한 글자가 여러 바이트)
  // 영문: 1자 ≈ 1/4 토큰
}
```

OpenAI tiktoken 라이브러리를 쓰지 않은 이유: 외부 의존성 추가 없이 서버리스 환경에서 동작해야 했고,
HuggingFace 모델의 토큰화 방식은 OpenAI와 달라 어차피 근사치다.
400~800토큰 범위에서는 이 추정치가 충분히 실용적이다.

### 오버랩 구현

```typescript
// 버퍼 끝 OVERLAP_TOKENS 분량을 다음 청크 시작에 포함
const words = content.split(/\s+/);
const overlapWords = Math.ceil(OVERLAP_TOKENS / 2);  // 80토큰 → 약 40단어
buffer = words.slice(-overlapWords).join(" ") + "\n";
```

오버랩이 없으면 청크 경계에서 잘린 문장이 검색에서 누락된다.
80토큰 오버랩은 일반적인 2~3문장 분량으로, 경계 근처의 개념이 양쪽 청크 모두에 포함된다.

---

## 임베딩: paraphrase-multilingual-MiniLM-L12-v2 (embedder.ts)

### 모델 선택

- **모델**: `sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2`
- **차원**: 768
- **특징**: 한/영 다국어 지원, 118M 파라미터 경량 모델

HuggingFace Inference API를 쓴 이유: 별도 임베딩 서버 운영 없이 서버리스 환경에서 동작.
자체 서버에 모델을 올리면 응답 속도는 빠르지만 운영 비용이 발생한다.

### HuggingFace 503 재시도 로직

```typescript
const MAX_RETRIES = 2;
const RETRY_DELAY_MS = 12_000;  // 12초

if (res.status === 503 && attempt < MAX_RETRIES) {
  // 모델이 cold start 상태 (사용 안 한 지 일정 시간 지나면 내려감)
  await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
  return callHFEmbedding(inputs, attempt + 1);
}
```

HuggingFace 무료 Inference API는 일정 시간 요청이 없으면 모델을 내린다.
첫 요청 시 503이 오고 12~30초 후 모델이 올라온다.
12초 대기 후 재시도하는 것으로 사용자 경험 영향 없이 처리한다.

### 배치 처리 + Rate Limit 대응

```typescript
const BATCH_SIZE = 8;

for (let i = 0; i < texts.length; i += BATCH_SIZE) {
  const batch = texts.slice(i, i + BATCH_SIZE);
  const embeddings = await callHFEmbedding(batch);
  results.push(...embeddings);

  if (i + BATCH_SIZE < texts.length) {
    await new Promise((r) => setTimeout(r, 500));  // 500ms 대기
  }
}
```

배치 크기 8로 제한한 이유: HuggingFace API의 단일 요청 페이로드 크기 제한.
배치 간 500ms 대기는 rate limit(분당 요청 수 제한) 대응이다.

### AbortController 타임아웃

```typescript
const FETCH_TIMEOUT_MS = 30_000;
const controller = new AbortController();
const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
```

서버리스 환경(Vercel)에서 외부 API 호출이 무한정 대기하면 함수 타임아웃 비용이 발생한다.
30초 후 강제 중단하고 명확한 에러 메시지를 반환한다.

---

## 2단계 검색: pgvector + bge-reranker (reranker.ts)

### 왜 벡터 검색만으로 부족한가

벡터 유사도(코사인 유사도)는 **의미적 근접성**을 측정하지만 정확한 관련성을 보장하지 않는다.

예: "운영체제 프로세스란?" 질문에서
- 벡터 검색 top-15에 "프로세스 정의", "프로세스 상태", "스레드 vs 프로세스",
  "CPU 스케줄링", "메모리 관리" 등이 포함될 수 있다.
- 이 중 실제로 질문에 도움이 되는 청크는 3~5개다.
- Reranker는 (query, chunk) 쌍의 **실제 관련도**를 교차 주의(cross-attention)로 계산한다.

### 2단계 전략

```
1단계: pgvector cosine similarity
    → top-15 (높은 recall, 낮은 precision)
    → threshold: 0.3 (너무 관련 없는 청크 사전 제거)

2단계: BAAI/bge-reranker-v2-m3
    → top-5 (높은 precision)
    → [query, chunk] 쌍으로 관련도 재계산
```

top-15 → top-5로 좁히는 이유: LLM 컨텍스트 윈도우를 아끼면서
가장 관련 있는 내용만 전달해 hallucination을 줄인다.

### Reranker Fallback

```typescript
try {
  const scores = await callReranker(pairs);
  // ... 재정렬
} catch (err) {
  console.warn("Reranker failed, falling back to vector similarity:", err);
  return candidates
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, topK)
    .map((c) => ({ ...c, rerankScore: c.similarity }));
}
```

Reranker API 장애 시 서비스 중단 없이 벡터 유사도 순으로 자동 fallback.
정밀도는 떨어지지만 서비스는 계속 동작한다.

### pgvector IVFFlat 인덱스

```sql
create index document_chunks_embedding_idx
  on document_chunks
  using ivfflat (embedding vector_cosine_ops)
  with (lists = 100);
```

**IVFFlat vs HNSW 선택**:
- HNSW: 더 높은 검색 정확도, 메모리 사용량 많음
- IVFFlat: 빌드 속도 빠름, 메모리 효율적, 소규모 데이터셋에서 충분한 정확도

강의자료 1개당 청크 수가 수백 개 수준이므로 IVFFlat으로 충분하다.
lists=100은 pgvector 권장값(전체 행 수의 sqrt).

---

## Phase 2 — Wiki 방식으로의 전환 (현재 chat/route.ts)

### 전환 결정

```typescript
/**
 * AI Tutor Chat — Wiki 기반 질문 응답
 *
 * 기존 RAG(벡터 검색) 방식 → Wiki 섹션 선택 방식으로 변경
 */
```

### 전환 이유

RAG 방식의 실제 운영 문제:
1. **지연 시간**: 질문마다 HuggingFace 임베딩 API 호출 → cold start 시 12초+
2. **일관성**: 같은 질문도 매번 다른 청크가 선택될 수 있음
3. **강의자료 특성**: RAG는 대규모 문서 코퍼스에서 강점을 발휘하지만,
   단일 강의자료 내 검색은 구조화된 Wiki가 더 예측 가능한 결과를 낸다.

### Wiki 방식 구현

```typescript
function selectRelevantSections(
  sections: WikiSection[],
  question: string,
  topK = MAX_SECTIONS  // 4
): WikiSection[] {
  const questionTokens = tokenize(question);

  const scored = sections.map((section) => {
    let score = 0;
    for (const qt of questionTokens) {
      if (titleTokens.some(t => t.includes(qt)))   score += 3;  // 제목 매칭
      if (keywordTokens.some(t => t.includes(qt))) score += 2;  // 키워드 매칭
      if (contentTokens.some(t => t.includes(qt))) score += 1;  // 본문 매칭
    }
    return { section, score };
  });

  // fallback: 관련 섹션이 없으면 앞 섹션들 반환
  return relevant.length > 0 ? relevant : sections.slice(0, topK);
}
```

Wiki는 `generated_contents` 테이블에 미리 생성·캐싱된다.
질문 시 임베딩 API 호출 없이 키워드 스코어링만으로 관련 섹션을 선택한다.

### 트레이드오프

| | RAG | Wiki |
|--|-----|------|
| 검색 방식 | 의미 기반 벡터 유사도 | 키워드 오버랩 스코어링 |
| 질문 응답 지연 | 임베딩 API 호출 포함 | 캐시에서 즉시 로드 |
| 유사 의미 검색 | 가능 ("빠른 정렬" → "퀵소트" 매칭) | 불가 (표면적 키워드만) |
| 강의자료 특화 | 범용적 | 구조화된 단일 문서에 최적 |

---

## 이미지 기반 PDF Vision Fallback (summary/route.ts)

### 문제

스캔본 PDF 또는 슬라이드 이미지 PDF는 텍스트 추출이 불가능하다.
`extractedText`가 거의 비어있어 RAG 파이프라인 자체가 동작하지 않는다.

### 감지 로직

```typescript
const isImageBased =
  doc.file_type === "PDF" &&
  fullText.length < IMAGE_PDF_THRESHOLD &&    // 전체 텍스트 1000자 미만
  pageTexts.every((t) => !t?.trim() || t.trim().length < 50);  // 모든 페이지 50자 미만
```

### Vision 처리

```typescript
// PDF를 base64로 인코딩해 Claude Vision에 직접 전달
const base64Pdf = Buffer.from(buffer).toString("base64");

content: [
  { type: "text", text: `${vs}~${ve}페이지를 분석해줘` },
  { type: "image_url", image_url: { url: `data:application/pdf;base64,${base64Pdf}` } },
]
```

Vision API 호출 시 5페이지씩 나눠 처리하는 이유: 한 번에 너무 많은 페이지를 보내면
Vercel 함수 타임아웃(60초)을 초과할 수 있다.

---

## 요약 Map-Reduce 방식 (summary/route.ts)

### 문제

100페이지 강의자료를 한 번에 LLM에 보낼 수 없다.
전형적인 슬라이드 1장이 약 500자라면, 100페이지 = 50,000자 = ~12,500토큰.
claude-sonnet-4-6의 max_tokens 제한을 고려하면 요약 출력까지 넣으면 불가능하다.

### 해결: 10페이지 단위 청크 + 누적 저장

```typescript
const CHUNK_SIZE = 10;

// startPage: 이전에 생성된 마지막 페이지 + 1
// endPage: startPage + 9
const startPage = force ? 1 : maxGeneratedPage + 1;
const endPage = Math.min(startPage + CHUNK_SIZE - 1, totalPages);
```

각 API 호출에서 10페이지 분량만 처리하고 `generated_contents`에 upsert로 누적:

```typescript
const mergedPages = force ? newPages : [...existingPages, ...newPages];
await supabase.from("generated_contents").upsert(
  { document_id: documentId, content_type: "summary", content_json: JSON.stringify(merged) },
  { onConflict: "document_id,content_type" }  // DB UNIQUE 제약으로 중복 방지
);
```

클라이언트는 "다음 10페이지" 버튼을 누를 때마다 이 API를 호출한다.
Vercel 서버리스 함수 타임아웃 내에서 처리 가능한 크기로 쪼갠 것이다.

### briefSummary 처리

전체 요약(briefSummary)은 첫 번째 청크에서만 생성하고 이후 청크에서는 재사용:

```typescript
briefSummary: isFirstChunk
  ? (chunkData.briefSummary ?? "")
  : (existing?.briefSummary ?? ""),
```

---

## 전체 설계에서 얻은 교훈

### 1. RAG가 항상 정답은 아니다 — 하지만 문제는 RAG가 아니라 의존성이었다
단일 문서 내 검색에서는 구조화된 Wiki + 키워드 매칭이
벡터 검색보다 예측 가능하고 빠를 수 있다.
RAG는 대규모 비구조 코퍼스에서 진가를 발휘한다.
(Phase 3에서 다시 보니, Phase 1의 문제는 RAG 자체가 아니라 불안정한 외부 무료 임베딩 API였다.)

### 2. 외부 API 의존성은 fallback이 필수다
HuggingFace cold start, 503 오류 같은 외부 API 장애는 반드시 발생한다.
Reranker 실패 시 vector similarity로 자동 fallback하는 구조가
서비스 안정성을 지켰다.

### 3. 서버리스 환경의 제약이 아키텍처를 결정한다
Vercel 함수 타임아웃(60초)이
- 임베딩 배치 크기를 8로 제한하고
- 요약을 10페이지 단위로 쪼개고
- Vision 처리를 5페이지씩 나누는
모든 결정의 근거가 되었다.

### 4. DB UNIQUE 제약이 캐시 정합성을 보장한다
`generated_contents (document_id, content_type) UNIQUE`는
애플리케이션 레벨이 아닌 DB 레벨에서 중복 생성을 원천 차단한다.
동시 요청이 와도 upsert로 안전하게 처리된다.

---

## Phase 3 — 문서 크기별 하이브리드

### Wiki 방식의 한계 (운영하며 발견)
- Wiki는 강의자료 **앞 10,000자만** 넣고 생성했다. 30~40쪽 자료는 뒷부분이 통째로 빠졌다.
- 사용자가 "Wiki 만들기"를 눌러야 튜터를 쓸 수 있었다 (1~2분 대기, 실패 시 튜터 전체 불가).
- 업로드 시 자동 생성도 검토했지만 기각: BYOK라 **튜터를 안 쓰는 사용자 크레딧까지 소모**하고,
  업로드 처리 시간(이미 PDF 파싱으로 무거움)에 1~2분을 더해 타임아웃 위험이 커진다.

### 전제를 다시 봄
1. **강의자료 한 권은 작다.** 30쪽 ≈ 3만 자 ≈ 2만 토큰. 최신 모델 컨텍스트에 통째로 들어간다.
2. **Phase 1의 실패 원인은 RAG가 아니라 HuggingFace 무료 API였다** (cold start 503 → 12초 대기).
   학교 게이트웨이(OpenAI 호환)가 임베딩 모델을 제공하는지 확인했더니 제공했다.

### 임베딩 모델 선정 — 직접 측정
강의자료는 **영어 용어 슬라이드 + 한국어 질문** 조합이 많다. 같은 문장 쌍으로 코사인 유사도를 비교:

| 모델 | "퀵정렬" ↔ "Quick Sort" | "퀵정렬" ↔ 무관한 문장 |
|---|---|---|
| text-embedding-3-small | 0.18 | 0.18 (구분 못 함) |
| **qwen3.7-text-embedding** (1024d) | **0.85** | 0.17 |

영어 슬라이드 5장 × 한국어 질문 5개 테스트에서 qwen은 5/5 정답 페이지를 1위로 찾았다 (질문당 임베딩 < 1초).

### 결정: 문서 크기로 전략을 나눈다 (`lib/ai/tutorContext.ts`)
```
질문
 ├─ 문서 ≤ 40,000자 → 원문 전체를 [p.N] 표시와 함께 컨텍스트로 (검색 없음, 검색 실수 0)
 └─ 문서 > 40,000자 → 첫 질문 때 페이지 단위 청크 임베딩 → document_chunks(pgvector) 저장
                      → 질문 임베딩 → 문서 내 코사인 검색 → 관련 페이지만 컨텍스트로
                      └─ 임베딩 실패/결과 부족 → 키워드 + 요약의 페이지별 keyTerms로 보완
스캔본(페이지 텍스트 없음) → 원문 대신 페이지별 요약을 "페이지 텍스트"로 사용
```

- **청킹은 페이지 단위.** Phase 1의 구조 기반 청커는 짧은 슬라이드 여러 장을 한 청크로 합치고 시작 페이지만 남겨
  출처 페이지가 틀어졌다. 슬라이드는 한 장이 하나의 의미 단위이고 답변 출처도 페이지로 보여주므로 페이지 경계를 넘지 않는다.
  청크 앞에 페이지 제목·keyTerms를 붙여 매칭을 돕는다.
- **임베딩은 지연 생성.** 업로드 시가 아니라 큰 문서의 첫 질문 때 1회. 튜터를 안 쓰면 비용 0.
- **ivfflat 인덱스 제거** (`011_tutor_embeddings.sql`). 문서 하나(수십~수백 청크) 안에서만 찾으므로
  `document_id` btree로 거른 뒤 정확 거리 계산이 더 정확하고 충분히 빠르다.
- **답변 출처.** 모델이 `(p.12)`로 인용 → 컨텍스트에 실제 있던 페이지만 추출 → 클릭하면 PDF 뷰어가 해당 페이지로 이동.

### 응답 지연 — 스트리밍과 모델 선택
약 3.8만 자 컨텍스트 실측 (스트리밍):

| 모델 | 첫 글자 | 완료 |
|---|---|---|
| claude-sonnet-4-6 | 1.3s | 14.4s |
| **claude-sonnet-5-5** | 2.7s | 7.1s |
| claude-haiku-4-5 | 0.9s | 4.5s |

기존엔 완료까지 기다렸다 한 번에 보여줘 14초 넘게 빈 화면이었다. NDJSON 스트리밍으로 바꿔 1~3초 안에 읽기 시작한다.
sonnet-5-5는 답 전에 보이지 않는 추론 토큰을 쓴다(600자 답변에 출력 토큰 1,367개) — `max_tokens`를 1,500 → 4,000으로 올렸다.

### 운영 중 발견한 버그: "이전 질문까지 같이 답함"
질문·답변을 한 번의 insert로 저장해 `created_at`이 같았고, 대화 기록을 불러올 때 순서가 뒤섞여
마지막에 이전 질문이 남았다 → 모델이 두 질문에 모두 답했다.
답변을 1ms 뒤 시각으로 저장하고, 같은 시각은 role로 2차 정렬하고, (질문, 답변) 쌍이 맞는 것만 넣도록 고쳤다.

### 트레이드오프
| | 원문 전체 (작은 문서) | 벡터 검색 (큰 문서) |
|---|---|---|
| 정확도 | 검색 실수 없음 | 관련 페이지를 놓칠 수 있음 |
| 비용 | 질문마다 입력 토큰 많음 | 첫 질문 임베딩 1회 + 적은 입력 |
| 문서 전체 질문 ("전체 요약") | 가능 | 부분적 — 요약 탭으로 유도 |
| 그림·도표 속 정보 | 불가 (텍스트만 추출) | 불가 |

