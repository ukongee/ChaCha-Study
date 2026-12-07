import { authorizeDocument } from "@/lib/server/access";
import { createServiceClient } from "@/lib/supabase/service";

interface Params {
  params: Promise<{ id: string }>;
}

export async function GET(req: Request, { params }: Params) {
  const { id } = await params;
  const access = await authorizeDocument(req, id);
  if (access instanceof Response) return access;
  const supabase = createServiceClient();

  const { data: doc } = await supabase
    .from("documents")
    .select("file_path")
    .eq("id", id)
    .single();

  if (!doc) return new Response("Not found", { status: 404 });
  // 보존 기간이 지나 원본이 지워진 문서 — 화면에서 "다시 올리기"를 띄우도록 구분한다
  if (!doc.file_path) return new Response("원본 파일이 보존 기간이 지나 삭제되었습니다.", { status: 410 });

  const { data } = await supabase.storage
    .from("documents")
    .createSignedUrl(doc.file_path, 3600); // 1 hour

  if (!data?.signedUrl) return new Response("Failed to generate URL", { status: 500 });

  return Response.json({ url: data.signedUrl });
}
