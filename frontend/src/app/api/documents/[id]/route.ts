import { authorizeDocument } from "@/lib/server/access";
import { createServiceClient } from "@/lib/supabase/service";

interface Params {
  params: Promise<{ id: string }>;
}

/** 클라이언트에 필요한 컬럼만 — user_id·api_key_hash 같은 내부 값은 내보내지 않는다 */
const DOCUMENT_COLUMNS =
  "id, original_file_name, file_type, page_count, file_size, embedding_status, created_at";

export async function GET(req: Request, { params }: Params) {
  const { id } = await params;
  const access = await authorizeDocument(req, id);
  if (access instanceof Response) return access;

  const supabase = createServiceClient();
  const { data } = await supabase.from("documents").select(DOCUMENT_COLUMNS).eq("id", id).maybeSingle();
  if (!data) return new Response("문서를 찾을 수 없습니다.", { status: 404 });
  return Response.json(data);
}

export async function DELETE(req: Request, { params }: Params) {
  const { id } = await params;
  const access = await authorizeDocument(req, id);
  if (access instanceof Response) return access;

  const supabase = createServiceClient();
  const { data: doc } = await supabase.from("documents").select("file_path").eq("id", id).maybeSingle();
  if (doc?.file_path) {
    await supabase.storage.from("documents").remove([doc.file_path]);
  }

  const { error } = await supabase.from("documents").delete().eq("id", id);
  if (error) return new Response(error.message, { status: 500 });
  return new Response(null, { status: 204 });
}
