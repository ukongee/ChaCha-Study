/**
 * AI 생성 결과 캐시 (generated_contents).
 *
 * (document_id, content_type) UNIQUE 제약 덕분에 문서당 종류별 결과는 하나뿐이고,
 * 동시에 생성 요청이 와도 upsert로 마지막 결과 하나만 남는다.
 */
import { createServiceClient } from "@/lib/supabase/service";

export type ContentType = "summary" | "exam-points" | "mindmap";

/** 저장된 결과를 파싱해 돌려준다. 없거나 깨져 있으면 null. */
export async function readCache<T = unknown>(documentId: string, type: ContentType): Promise<T | null> {
  const { data, error } = await createServiceClient()
    .from("generated_contents")
    .select("content_json")
    .eq("document_id", documentId)
    .eq("content_type", type)
    .maybeSingle();
  if (error) console.error(`[cache:${type}] read:`, error.message);
  if (!data) return null;
  try {
    return JSON.parse(data.content_json) as T;
  } catch {
    return null;
  }
}

/** 결과 저장. 실패해도 생성 결과는 사용자에게 돌려줘야 하므로 throw하지 않고 로그만 남긴다. */
export async function writeCache(documentId: string, type: ContentType, value: unknown): Promise<void> {
  const { error } = await createServiceClient()
    .from("generated_contents")
    .upsert(
      { document_id: documentId, content_type: type, content_json: typeof value === "string" ? value : JSON.stringify(value) },
      { onConflict: "document_id,content_type" }
    );
  if (error) console.error(`[cache:${type}] write:`, error.message);
}

/** GET 핸들러용: 저장된 결과가 있으면 200 JSON, 없으면 404. */
export async function cachedResponse(documentId: string, type: ContentType): Promise<Response> {
  const value = await readCache(documentId, type);
  return value === null ? new Response(null, { status: 404 }) : Response.json(value);
}
