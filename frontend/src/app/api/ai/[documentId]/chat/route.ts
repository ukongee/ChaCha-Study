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
import { authorizeDocument } from "@/lib/server/access";
import { createServiceClient } from "@/lib/supabase/service";
import { createAiClient, createCompletionStream, requireApiKey, handleAiError } from "@/lib/ai/client";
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

type Msg = { role: string; content: string };

/**
 * 이전 대화를 (질문 → 답변) 쌍으로 정리한다.
 * 예전 기록은 질문·답변이 같은 created_at으로 저장돼 순서가 뒤섞일 수 있고, 그러면 마지막에
 * 이전 질문이 남아 모델이 "이전 질문 + 지금 질문"에 같이 답한다. 짝이 맞는 쌍만 남긴다.
 * 이전 답변은 길이를 줄여 넣는다 (맥락 참고용, 토큰·지연 절약).
 */
function pairTurns(rows: Msg[], maxPairs = 3, answerCap = 800): Msg[] {
  const pairs: Msg[][] = [];
  for (let i = 0; i < rows.length - 1; i++) {
    if (rows[i].role === "user" && rows[i + 1].role === "assistant") {
      const a = rows[i + 1].content;
      pairs.push([
        { role: "user", content: rows[i].content },
        { role: "assistant", content: a.length > answerCap ? `${a.slice(0, answerCap)}…(이하 생략)` : a },
      ]);
      i++;
    }
  }
  return pairs.slice(-maxPairs).flat();
}

/** "그거 더 자세히" 같은 짧은 후속 질문은 그 자체로는 검색이 안 되므로 직전 질문을 붙여 찾는다 */
function retrievalQuery(question: string, history: { role: string; content: string }[]): string {
  if (question.length >= 30) return question;
  const prev = [...history].reverse().find((m) => m.role === "user")?.content;
  return prev ? `${prev}\n${question}` : question;
}

export async function POST(req: Request, { params }: Params) {
  const { documentId } = await params;
  const access = await authorizeDocument(req, documentId);
  if (access instanceof Response) return access;

  const apiKey = requireApiKey(req);
  if (apiKey instanceof Response) return apiKey;

  const supabase = createServiceClient();
  const body = await req.json().catch(() => ({}));
  const question: string = typeof body.question === "string" ? body.question.trim() : "";
  if (!question) return new Response("질문이 비어있습니다.", { status: 400 });

  const ai = createAiClient(apiKey);

  // 최근 대화 기록 — 같은 시각이면 질문이 답변보다 앞에 오도록 role로 2차 정렬
  const { data: history } = await supabase
    .from("chat_messages")
    .select("role, content")
    .eq("document_id", documentId)
    .order("created_at", { ascending: false })
    .order("role", { ascending: true })
    .limit(12);
  const recentHistory = pairTurns(((history ?? []) as Msg[]).reverse());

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
5. 강의자료의 영어 용어는 그대로 함께 써 주세요.
6. 이전 대화는 맥락 참고용입니다. **마지막 질문 하나에만** 답하고, 이전 질문에 다시 답하거나 이전 답변을 정정·요약하지 마세요.${
            ctx.mode === "full" ? "" : "\n7. 아래는 질문과 관련된 페이지만 골라 넣은 것입니다. 다른 페이지 내용은 단정하지 마세요."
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
      // sonnet-5-5는 답을 쓰기 전 보이지 않는 추론에 토큰을 쓴다(실측: 600자 답변에 출력 토큰 1,367개).
      // 1,500이면 긴 답이 잘리거나 비어서 나온다.
      max_tokens: 4000,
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
      let finishReason: string | null | undefined;
      try {
        for await (const chunk of stream) {
          finishReason = chunk.choices?.[0]?.finish_reason ?? finishReason;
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
        console.error(`[chat] empty answer, finish_reason=${finishReason}`);
        send({ t: "error", v: "답변을 생성하지 못했습니다. 질문을 조금 좁혀서 다시 시도해주세요." });
        controller.close();
        return;
      }

      if (finishReason === "length") {
        const note = "\n\n_(답변이 길어 여기서 끊겼습니다. \"이어서\"라고 물어보면 계속 설명해요.)_";
        answer += note;
        send({ t: "delta", v: note });
      }

      // 인용된 페이지 우선, 없으면 검색 상위 페이지(전체 모드에선 표시하지 않음)
      const cited = citedPages(answer, ctx.pages);
      const pages = cited.length > 0 ? cited : ctx.mode === "full" ? [] : ctx.pages.slice(0, 3);
      const sources = pages.map((page) => ({ page, sectionTitle: null, excerpt: "" }));

      // 질문·답변이 같은 시각으로 저장되면 순서가 뒤섞이므로 답변을 1ms 뒤로 명시한다
      const askedAt = new Date();
      const { error: saveError } = await supabase.from("chat_messages").insert([
        { document_id: documentId, role: "user", content: question, created_at: askedAt.toISOString() },
        {
          document_id: documentId,
          role: "assistant",
          content: answer,
          sources: sources.length > 0 ? sources : null,
          created_at: new Date(askedAt.getTime() + 1).toISOString(),
        },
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

export async function GET(req: Request, { params }: Params) {
  const { documentId } = await params;
  const access = await authorizeDocument(req, documentId);
  if (access instanceof Response) return access;
  const supabase = createServiceClient();

  const { data } = await supabase
    .from("chat_messages")
    .select("id, role, content, sources, created_at")
    .eq("document_id", documentId)
    .order("created_at", { ascending: true })
    .order("role", { ascending: false });

  return Response.json(data ?? []);
}

export async function DELETE(req: Request, { params }: Params) {
  const { documentId } = await params;
  const access = await authorizeDocument(req, documentId);
  if (access instanceof Response) return access;
  const supabase = createServiceClient();

  await supabase.from("chat_messages").delete().eq("document_id", documentId);
  return new Response(null, { status: 204 });
}
