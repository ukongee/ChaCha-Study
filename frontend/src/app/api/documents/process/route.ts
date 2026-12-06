import { requireApiKey } from "@/lib/ai/client";
import { createServiceClient } from "@/lib/supabase/service";
import { resolveUser } from "@/lib/resolveUser";
import { parsePdf } from "@/lib/parser/pdf";
import { parsePptx, parsePpt } from "@/lib/parser/pptx";

export const maxDuration = 300;

/** signed-url 라우트가 만드는 경로: {uuid}/original.{ext} */
const UPLOAD_PATH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/original\.(pdf|ppt|pptx)$/i;

export async function POST(req: Request) {
  const apiKey = requireApiKey(req);
  if (apiKey instanceof Response) return apiKey;

  const ctx = await resolveUser(req);
  if (!ctx) return new Response("먼저 설정에서 API 키를 저장해주세요.", { status: 401 });

  const body = await req.json().catch(() => null);
  if (
    !body?.path ||
    !body?.documentId ||
    !body?.filename ||
    !body?.fileType ||
    typeof body?.fileSize !== "number"
  ) {
    return new Response("필수 파라미터가 누락되었습니다.", { status: 400 });
  }

  const { path: storagePath, documentId, filename, fileType, fileSize } = body;
  const supabase = createServiceClient();

  // path·documentId는 클라이언트가 보내므로 그대로 믿지 않는다.
  // signed-url이 발급한 형태({documentId}/original.{ext})여야 하고, 아직 등록되지 않은 문서여야 한다.
  // (안 그러면 남의 문서 경로로 그 파일을 가져가거나, 실패 정리 단계에서 남의 파일을 지울 수 있다)
  if (!UPLOAD_PATH.test(storagePath) || storagePath.split("/")[0] !== documentId) {
    return new Response("잘못된 업로드 경로입니다.", { status: 400 });
  }
  const { data: existing } = await supabase.from("documents").select("id").eq("id", documentId).maybeSingle();
  if (existing) return new Response("이미 처리된 문서입니다.", { status: 409 });

  const { data: fileBlob, error: dlError } = await supabase.storage
    .from("documents")
    .download(storagePath);

  if (dlError || !fileBlob) {
    console.error("Download error:", dlError);
    return new Response("업로드된 파일을 처리할 수 없습니다.", { status: 500 });
  }

  const buffer = await fileBlob.arrayBuffer();

  let parseResult: { fullText: string; pageTexts: string[]; pageCount: number };
  try {
    if (fileType === "PDF") {
      parseResult = await parsePdf(buffer);
    } else if (fileType === "PPTX") {
      parseResult = await parsePptx(buffer);
    } else {
      parseResult = await parsePpt(buffer);
    }
  } catch (e) {
    console.error("Parse error:", e);
    await supabase.storage.from("documents").remove([storagePath]);
    return new Response("파일 파싱에 실패했습니다.", { status: 422 });
  }

  const { data: doc, error: dbError } = await supabase
    .from("documents")
    .insert({
      id: documentId,
      original_file_name: filename,
      file_path: storagePath,
      file_type: fileType,
      extracted_text: parseResult.fullText,
      page_texts_json: JSON.stringify(parseResult.pageTexts),
      page_count: parseResult.pageCount,
      file_size: fileSize,
      embedding_status: "pending",
      user_id: ctx.userId,
    })
    .select("id, original_file_name, file_type, page_count, file_size, embedding_status, created_at")
    .single();

  if (dbError || !doc) {
    await supabase.storage.from("documents").remove([storagePath]);
    console.error("DB error:", dbError);
    return new Response("문서 저장에 실패했습니다.", { status: 500 });
  }

  return Response.json(doc, { status: 201 });
}
