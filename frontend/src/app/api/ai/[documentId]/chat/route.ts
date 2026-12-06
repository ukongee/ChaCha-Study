/**
 * AI Tutor Chat — 강의자료 기반 질문 응답
 *
 * 컨텍스트는 문서 크기에 따라 다르게 만든다 (lib/ai/tutorContext.ts):
 *   - 작은 문서: 원문 전체를 페이지 표시와 함께 넣는다 (검색 없음)
 *   - 큰 문서  : 게이트웨이 임베딩(qwen)으로 관련 페이지 검색, 실패하면 키워드 + 요약 keyTerms
 * 답변은 참고한 페이지를 (p.N)으로 표시하고, sources에 페이지 번호를 담아 PDF 이동에 쓴다.
 *
 * 응답은 NDJSON 스트림: {"t":"delta","v":"..."} 반복 → {"t":"done","sources":[...]}
 * (중간 오류는 {"t":"error","v":"..."}). 다 쓸 때까지 기다리면 10초 넘게 빈 화면이라 흘려보낸다.
 */
import { createServiceClient } from "@/lib/supabase/service";
import { createAiClient, createCompletionStream, getApiKey, ApiKeyMissingError, handleAiError } from "@/lib/ai/client";
import { TUTOR_MODEL } from "@/lib/ai/models";
import { NO_LATEX_RULE } from "@/lib/ai/context";
import { buildTutorContext } from "@/lib/ai/tutorContext";

const MODEL = TUTOR_MODEL;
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

/** "그거 더 자세히" 같은 짧은 후속 질문은 그 자체로는 검색이 안 되므로 직전 질문을 붙여 찾는다 */
function retrievalQuery(question: string, history: { role: string; content: string }[]): string {
  if (question.length >= 30) return question;
  const prev = [...history].reverse().find((m) => m.role === "user")?.content;
  return prev ? `${prev}\n${question}` : question;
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

  // 최근 대화 기록 (최대 8개)
  const { data: history } = await supabase
    .from("chat_messages")
    .select("role, content")
    .eq("document_id", documentId)
    .order("created_at", { ascending: false })
    .limit(8);
  const recentHistory = (history ?? []).reverse() as { role: string; content: string }[];

  const t0 = Date.now();
  const ctx = await buildTutorContext(ai, documentId, retrievalQuery(question, recentHistory));
  if (!ctx) {
    return new Response("문서 내용을 불러올 수 없습니다. 문서가 정상적으로 업로드되었는지 확인해주세요.", {
      status: 400,
    });
  }
  console.log(`[chat] mode=${ctx.mode} pages=${ctx.pages.length} summaryBased=${ctx.usedSummary} ctx=${Date.now() - t0}ms`);

  let stream;
  try {
    stream = await createCompletionStream(ai, {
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
4. 핵심부터 간결하게 답하세요. 학생이 더 물어보면 그때 자세히 설명합니다.
5. 강의자료의 영어 용어는 그대로 함께 써 주세요.${
            ctx.mode === "full" ? "" : "\n6. 아래는 질문과 관련된 페이지만 골라 넣은 것입니다. 다른 페이지 내용은 단정하지 마세요."
          }${ctx.usedSummary ? "\n(이 문서는 스캔본이라 원문 대신 페이지별 요약을 제공합니다.)" : ""}

[강의자료]
${ctx.contextText}`,
        },
        ...recentHistory.map((m) => ({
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

  const encoder = new TextEncoder();
  const body$ = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (obj: unknown) => controller.enqueue(encoder.encode(JSON.stringify(obj) + "\n"));
      let answer = "";
      try {
        for await (const chunk of stream) {
          const delta = chunk.choices?.[0]?.delta?.content;
          if (delta) {
            answer += delta;
            send({ t: "delta", v: delta });
          }
        }
      } catch (e) {
        console.error("[chat] stream error:", e instanceof Error ? e.message : e);
        send({ t: "error", v: "답변 도중 연결이 끊겼습니다. 다시 시도해주세요." });
        controller.close();
        return;
      }

      if (!answer.trim()) {
        send({ t: "error", v: "답변을 생성하지 못했습니다. 다시 시도해주세요." });
        controller.close();
        return;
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
      console.log(`[chat] done total=${Date.now() - t0}ms chars=${answer.length}`);

      send({ t: "done", sources });
      controller.close();
    },
  });

  return new Response(body$, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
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
