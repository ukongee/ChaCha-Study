/**
 * 임베딩 — 학교 AI 게이트웨이(OpenAI 호환 /embeddings) 사용.
 *
 * 예전에는 HuggingFace 무료 Inference API를 써서 첫 호출마다 cold start 503 → 12초 대기가
 * 있었다. 같은 게이트웨이를 쓰면 대기가 없고, 사용자 본인 키(BYOK)로 과금된다.
 */
import type OpenAI from "openai";
import { EMBEDDING_MODEL, EMBEDDING_DIM } from "@/lib/ai/models";

const BATCH_SIZE = 32;

export async function embedBatch(ai: OpenAI, texts: string[]): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += BATCH_SIZE) {
    const res = await ai.embeddings.create({
      model: EMBEDDING_MODEL,
      input: texts.slice(i, i + BATCH_SIZE),
    });
    const sorted = [...res.data].sort((a, b) => a.index - b.index);
    for (const d of sorted) {
      if (d.embedding.length !== EMBEDDING_DIM) {
        throw new Error(`임베딩 차원 불일치: ${d.embedding.length} (기대값 ${EMBEDDING_DIM})`);
      }
      out.push(d.embedding);
    }
  }
  return out;
}

export async function embedText(ai: OpenAI, text: string): Promise<number[]> {
  return (await embedBatch(ai, [text]))[0];
}
