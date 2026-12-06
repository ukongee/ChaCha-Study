/**
 * AI Tutor Chat — 강의자료 기반 질문 응답
 *
 * 컨텍스트는 문서 크기에 따라 다르게 만든다 (lib/ai/tutorContext.ts):
 *   - 작은 문서: 원문 전체를 페이지 표시와 함께 넣는다 (검색 없음)
 *   - 큰 문서  : 게이트웨이 임베딩(qwen)으로 관련 페이지 검색, 실패하면 키워드 + 요약 keyTerms
 * 답변은 참고한 페이지를 (p.N)으로 표시하고, sources에 페이지 번호를 담아 PDF 이동에 쓴다.
 */
import { createServiceClient } from "@/lib/supabase/service";
import { createAiClient, createCompletion, getApiKey, ApiKeyMissingError, handleAiError } from "@/lib/ai/client";
import { SMART_MODEL } from "@/lib/ai/models";
import { NO_LATEX_RULE } from "@/lib/ai/context";
import { buildTutorContext } from "@/lib/ai/tutorContext";

const MODEL = SMART_MODEL;
export const maxDuration = 300;

interface Params {
  params: Promise<{ documentId: string }>;
}

/** 답변에서 인용한 페이지 번호 추출 (컨텍스트에 실제로 있던 페이지만) */
function citedPages(answer: string, allowed: number[]): number[] {
  const set = new Set(allowed);
  const found: number[] = [];
  for (const m of answer.matchAll(/p\.\s?(\d{1,4})(?:\s?[-~]\s?(\d{1,4}))?/g)) {
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    for (let n = a; n <= Math.min(b, a + 10); n++) if (set.has(n) && !found.includes(n)) found.push(n);
  }
  return found;
}

export async function POST(req: Request, { params }: Params) {
  const { documentId } = await params;

  let apiKey: string;
  try {
    apiKey = getApiKey(req);
  } catch (e) {
    if (e instanceof ApiKeyMissingError) return new Response(e.message, { status: 400 });
    throw e;
  }

  const supabase = createServiceClient();
  const body = await req.json().catch(() => ({}));
  const question: string = typeof body.question === "string" ? body.question.trim() : "";
  if (!question) return new Response("질문이 비어있습니다.", { status: 400 });

  const ai = createAiClient(apiKey);

  const ctx = await buildTutorContext(ai, documentId, question);
  if (!ctx) {
    return new Response("문서 내용을 불러올 수 없습니다. 문서가 정상적으로 업로드되었는지 확인해주세요.", {
      status: 400,
    });
  }
  console.log(`[chat] mode=${ctx.mode} pages=${ctx.pages.length} summaryBased=${ctx.usedSummary}`);

  // 최근 대화 기록 (최대 8개)
  const { data: history } = await supabase
    .from("chat_messages")
    .select("role, content")
    .eq("document_id", documentId)
    .order("created_at", { ascending: false })
    .limit(8);
  const recentHistory = (history ?? []).reverse();

  let completion;
  try {
    completion = await createCompletion(ai, {
      model: MODEL,
      messages: [
        {
          role: "system",
          content: `당신은 강의자료 기반 학습 도우미입니다.
${NO_LATEX_RULE}

[답변 규칙]
1. 반드시 아래 [강의자료]를 근거로 답변하세요. 각 페이지는 [p.번호] 로 시작합니다.
2. 근거로 쓴 문장 뒤에 (p.12) 처럼 페이지를 표시하세요. 여러 페이지면 (p.3, p.7).
3. 강의자료에 없는 내용은 "강의자료에서는 확인되지 않습니다"라고 밝힌 뒤, 필요하면 일반 지식으로 보충하세요.
4. 시험 대비 관점으로 핵심을 먼저 말하고, 필요하면 구체적으로 보충하세요.
5. 학생이 이해하기 쉽게 설명하세요. 강의자료의 영어 용어는 그대로 함께 써 주세요.${
            ctx.mode === "full" ? "" : "\n6. 아래는 질문과 관련된 페이지만 골라 넣은 것입니다. 다른 페이지 내용은 단정하지 마세요."
          }${ctx.usedSummary ? "\n(이 문서는 스캔본이라 원문 대신 페이지별 요약을 제공합니다.)" : ""}

[강의자료]
${ctx.contextText}`,
        },
        ...recentHistory.map((m: { role: string; content: string }) => ({
          role: m.role as "user" | "assistant",
          content: m.content,
        })),
        { role: "user", content: question },
      ],
      max_tokens: 1500,
      temperature: 0.3,
    });
  } catch (e) {
    return handleAiError(e);
  }

  const answer = completion.choices?.[0]?.message?.content ?? "";
  if (!answer.trim()) {
    return new Response("답변을 생성하지 못했습니다. 다시 시도해주세요.", { status: 502 });
  }

  // 인용된 페이지 우선, 없으면 검색 상위 페이지(전체 모드에선 표시하지 않음)
  const cited = citedPages(answer, ctx.pages);
  const pages = cited.length > 0 ? cited : ctx.mode === "full" ? [] : ctx.pages.slice(0, 3);
  const sources = pages.map((page) => ({ page, sectionTitle: null, excerpt: "" }));

  const { error: saveError } = await supabase.from("chat_messages").insert([
    { document_id: documentId, role: "user", content: question },
    { document_id: documentId, role: "assistant", content: answer, sources: sources.length > 0 ? sources : null },
  ]);
  if (saveError) console.error("[chat] history save failed:", saveError.message);

  return Response.json({ role: "assistant", content: answer, sources });
}

export async function GET(_req: Request, { params }: Params) {
  const { documentId } = await params;
  const supabase = createServiceClient();

  const { data } = await supabase
    .from("chat_messages")
    .select("id, role, content, sources, created_at")
    .eq("document_id", documentId)
    .order("created_at", { ascending: true });

  return Response.json(data ?? []);
}

export async function DELETE(_req: Request, { params }: Params) {
  const { documentId } = await params;
  const supabase = createServiceClient();

  await supabase.from("chat_messages").delete().eq("document_id", documentId);
  return new Response(null, { status: 204 });
}
