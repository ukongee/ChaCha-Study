/**
 * 문서 접근 권한 — 문서 단위 API는 모두 이 가드를 통과해야 한다.
 *
 * 서버는 service role 클라이언트로 DB에 접근하므로 RLS가 적용되지 않는다.
 * 그래서 "이 요청자가 이 문서의 주인인가"를 애플리케이션에서 직접 확인한다.
 *   - user_id가 있는 문서: resolveUser(기기 ID → API 키 순)로 찾은 사용자와 비교
 *   - 예전 문서(user_id 없음): API 키 해시와 비교
 * 주인이 아니면 403이 아니라 404를 돌려준다 (다른 사람 문서의 존재 여부도 알려주지 않음).
 */
import { createServiceClient } from "@/lib/supabase/service";
import { resolveUser, resolveKeyHash } from "@/lib/resolveUser";

const NOT_FOUND = () => new Response("문서를 찾을 수 없습니다.", { status: 404 });

export interface DocumentAccess {
  documentId: string;
}

async function isOwner(req: Request, doc: { user_id: string | null; api_key_hash: string | null }): Promise<boolean> {
  if (doc.user_id) {
    const ctx = await resolveUser(req);
    return ctx?.userId === doc.user_id;
  }
  if (doc.api_key_hash) return resolveKeyHash(req) === doc.api_key_hash;
  return false;
}

/** 요청자가 문서 주인이면 접근 정보를, 아니면 404 Response를 돌려준다. */
export async function authorizeDocument(req: Request, documentId: string): Promise<DocumentAccess | Response> {
  const supabase = createServiceClient();
  const { data: doc, error } = await supabase
    .from("documents")
    .select("user_id, api_key_hash")
    .eq("id", documentId)
    .maybeSingle();
  if (error) console.error("[access] document lookup:", error.message);
  if (!doc || !(await isOwner(req, doc))) return NOT_FOUND();
  return { documentId };
}

/** 퀴즈/플래시카드 세트처럼 문서에 딸린 행: 세트 → 문서 주인 확인. */
export async function authorizeSet(
  req: Request,
  table: "quiz_sets" | "flashcard_sets",
  setId: string
): Promise<DocumentAccess | Response> {
  const supabase = createServiceClient();
  const { data } = await supabase.from(table).select("document_id").eq("id", setId).maybeSingle();
  if (!data) return NOT_FOUND();
  return authorizeDocument(req, data.document_id);
}
