/**
 * AI 튜터 컨텍스트 구성 — 문서 크기에 따라 전략을 나눈다.
 *
 *   1. full    : 전체 글자 수 ≤ FULL_CONTEXT_CHARS → 원문을 페이지 표시와 함께 통째로 넣는다.
 *                강의자료 대부분이 여기에 해당하며, 검색 단계가 없으니 엉뚱한 곳을 고를 일이 없다.
 *   2. vector  : 큰 문서 → 첫 질문 때 청크를 임베딩해 document_chunks에 저장하고 의미 검색.
 *   3. keyword : 임베딩 실패 / 결과 부족 시 → 키워드 매칭 + 요약의 페이지별 keyTerms로 보완
 *                (영문 용어 ↔ 한국어 질문 매칭을 keyTerms가 일부 메워 준다).
 *
 * 스캔본(페이지 글자가 거의 없음)은 원문 대신 페이지별 요약을 "페이지 텍스트"로 쓴다.
 */
import type OpenAI from "openai";
import { createServiceClient } from "@/lib/supabase/service";
import { embedBatch, embedText } from "@/lib/rag/embedder";

export const FULL_CONTEXT_CHARS = 40_000;
const RETRIEVAL_BUDGET_CHARS = 16_000;
const PAGE_CHAR_CAP = 4_000;
const SCANNED_MIN_CHARS = 150;

export interface PageText {
  page: number;
  text: string;
  keyTerms: string[];
  title?: string;
}

export interface TutorContext {
  mode: "full" | "vector" | "keyword";
  contextText: string;
  pages: number[]; // 컨텍스트에 들어간 페이지 (관련도 순)
  usedSummary: boolean;
}

interface SummaryPage {
  page: number;
  title?: string;
  summary?: string;
  detailedExplanation?: string;
  keyTerms?: string[];
}

async function loadSummaryPages(documentId: string): Promise<SummaryPage[]> {
  const supabase = createServiceClient();
  const { data } = await supabase
    .from("generated_contents")
    .select("content_json")
    .eq("document_id", documentId)
    .eq("content_type", "summary")
    .maybeSingle();
  if (!data) return [];
  try {
    return (JSON.parse(data.content_json).pages ?? []) as SummaryPage[];
  } catch {
    return [];
  }
}

export async function loadPages(documentId: string): Promise<{ pages: PageText[]; usedSummary: boolean }> {
  const supabase = createServiceClient();
  const [{ data: doc }, summaryPages] = await Promise.all([
    supabase.from("documents").select("extracted_text, page_texts_json").eq("id", documentId).maybeSingle(),
    loadSummaryPages(documentId),
  ]);

  const terms = new Map<number, SummaryPage>();
  for (const s of summaryPages) if (s?.page) terms.set(s.page, s);

  let raw: string[] = [];
  try {
    raw = doc?.page_texts_json ? JSON.parse(doc.page_texts_json) : [];
  } catch { /* ignore */ }
  if (raw.length === 0 && doc?.extracted_text) raw = [doc.extracted_text];

  const isScanned = raw.length === 0 || raw.every((t) => (t ?? "").trim().length < SCANNED_MIN_CHARS);

  if (isScanned && summaryPages.length > 0) {
    return {
      usedSummary: true,
      pages: summaryPages.map((s) => ({
        page: s.page,
        title: s.title,
        keyTerms: s.keyTerms ?? [],
        text: [s.title, s.summary, s.detailedExplanation].filter(Boolean).join("\n"),
      })),
    };
  }

  return {
    usedSummary: false,
    pages: raw
      .map((t, i) => ({
        page: i + 1,
        text: (t ?? "").trim(),
        title: terms.get(i + 1)?.title,
        keyTerms: terms.get(i + 1)?.keyTerms ?? [],
      }))
      .filter((p) => p.text),
  };
}

function formatPages(pages: PageText[]): string {
  return pages
    .map((p) => `[p.${p.page}${p.title ? ` · ${p.title}` : ""}]\n${p.text.slice(0, PAGE_CHAR_CAP)}`)
    .join("\n\n");
}

// ── 키워드 검색 ─────────────────────────────────────────────────────────────
function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^가-힣a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

function keywordRank(pages: PageText[], question: string): PageText[] {
  const q = tokenize(question);
  if (q.length === 0) return [];
  const match = (tokens: string[], qt: string) => tokens.some((t) => t.includes(qt) || qt.includes(t));
  return pages
    .map((p) => {
      const titleT = tokenize(p.title ?? "");
      const termT = p.keyTerms.flatMap(tokenize);
      const bodyT = tokenize(p.text);
      let score = 0;
      for (const qt of q) {
        if (match(titleT, qt)) score += 3;
        if (match(termT, qt)) score += 3;
        if (match(bodyT, qt)) score += 1;
      }
      return { p, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.p);
}

// ── 벡터 검색 ───────────────────────────────────────────────────────────────
const CHUNK_CHARS = 1_500;

/**
 * 페이지 단위 청킹: 슬라이드는 한 장이 하나의 의미 단위이고, 답변 출처도 페이지로 보여주기 때문에
 * 페이지 경계를 넘어 합치지 않는다. 긴 페이지만 CHUNK_CHARS 단위로 나눈다.
 * 청크 앞에 페이지 제목·keyTerms를 붙여 영문 용어 ↔ 한국어 질문 매칭을 돕는다.
 */
function pageChunks(pages: PageText[]) {
  const out: { content: string; chunkIndex: number; pageNumber: number; sectionTitle: string | null }[] = [];
  for (const p of pages) {
    const head = [p.title, p.keyTerms.length ? `키워드: ${p.keyTerms.join(", ")}` : ""].filter(Boolean).join("\n");
    for (let i = 0; i < p.text.length; i += CHUNK_CHARS) {
      const body = p.text.slice(i, i + CHUNK_CHARS).trim();
      if (body.length < 20 && i > 0) continue;
      out.push({
        content: head ? `${head}\n${body}` : body,
        chunkIndex: out.length,
        pageNumber: p.page,
        sectionTitle: p.title ?? null,
      });
    }
  }
  return out;
}
/** 문서 청크 임베딩이 없으면 만든다 (첫 질문 때 1회). */
async function ensureEmbeddings(ai: OpenAI, documentId: string, pages: PageText[]): Promise<void> {
  const supabase = createServiceClient();
  const { count } = await supabase
    .from("document_chunks")
    .select("id", { count: "exact", head: true })
    .eq("document_id", documentId);
  if ((count ?? 0) > 0) return;

  const chunks = pageChunks(pages);
  if (chunks.length === 0) return;

  const embeddings = await embedBatch(ai, chunks.map((c) => c.content));
  const rows = chunks.map((c, i) => ({
    document_id: documentId,
    content: c.content,
    chunk_index: c.chunkIndex,
    page_number: c.pageNumber,
    section_title: c.sectionTitle,
    embedding: JSON.stringify(embeddings[i]),
  }));
  for (let i = 0; i < rows.length; i += 200) {
    const { error } = await supabase.from("document_chunks").insert(rows.slice(i, i + 200));
    if (error) throw new Error(`청크 저장 실패: ${error.message}`);
  }
}

async function vectorRankPages(ai: OpenAI, documentId: string, pages: PageText[], question: string): Promise<number[]> {
  await ensureEmbeddings(ai, documentId, pages);
  const q = await embedText(ai, question);
  const supabase = createServiceClient();
  const { data, error } = await supabase.rpc("match_document_chunks", {
    query_embedding: JSON.stringify(q),
    match_document_id: documentId,
    match_count: 24,
    match_threshold: 0,
  });
  if (error) throw new Error(`벡터 검색 실패: ${error.message}`);
  const seen = new Set<number>();
  const ordered: number[] = [];
  for (const row of (data ?? []) as { page_number: number | null }[]) {
    if (row.page_number && !seen.has(row.page_number)) {
      seen.add(row.page_number);
      ordered.push(row.page_number);
    }
  }
  return ordered;
}

// ── 진입점 ──────────────────────────────────────────────────────────────────
export async function buildTutorContext(ai: OpenAI, documentId: string, question: string): Promise<TutorContext | null> {
  const { pages, usedSummary } = await loadPages(documentId);
  if (pages.length === 0) return null;

  const total = pages.reduce((n, p) => n + Math.min(p.text.length, PAGE_CHAR_CAP), 0);
  if (total <= FULL_CONTEXT_CHARS) {
    return { mode: "full", contextText: formatPages(pages), pages: pages.map((p) => p.page), usedSummary };
  }

  const byPage = new Map(pages.map((p) => [p.page, p]));
  let ranked: number[] = [];
  let mode: TutorContext["mode"] = "vector";
  try {
    ranked = await vectorRankPages(ai, documentId, pages, question);
  } catch (e) {
    console.error("[tutor] vector search failed → keyword fallback:", e instanceof Error ? e.message : e);
    mode = "keyword";
  }

  // 벡터 결과가 부족하면 키워드 결과로 채운다
  if (ranked.length < 3) {
    if (ranked.length === 0) mode = "keyword";
    for (const p of keywordRank(pages, question)) if (!ranked.includes(p.page)) ranked.push(p.page);
  }
  if (ranked.length === 0) ranked = pages.slice(0, 6).map((p) => p.page);

  const picked: PageText[] = [];
  let budget = RETRIEVAL_BUDGET_CHARS;
  for (const n of ranked) {
    const p = byPage.get(n);
    if (!p) continue;
    const len = Math.min(p.text.length, PAGE_CHAR_CAP);
    if (picked.length > 0 && len > budget) break;
    picked.push(p);
    budget -= len;
  }
  // 문서 흐름대로 읽히게 페이지 순으로 정렬해서 넣되, 관련도 순서는 pages에 남긴다
  const inOrder = [...picked].sort((a, b) => a.page - b.page);
  return { mode, contextText: formatPages(inOrder), pages: picked.map((p) => p.page), usedSummary };
}
