/**
 * 원본 PDF 다시 올리기 — 보존 기간이 지나 원본이 지워진 문서에 파일만 다시 붙인다.
 * 추출 텍스트·요약·퀴즈·메모 등은 그대로 두고 file_path 만 되살린다.
 *
 *   POST  → 서명된 업로드 URL 발급 (경로는 서버가 정한다: {id}/original.pdf)
 *   (브라우저가 Storage에 직접 PUT)
 *   PUT   → 올라온 파일을 확인(PDF인지, 페이지 수가 같은지)하고 문서에 연결
 */
import { getDocumentProxy } from "unpdf";
import { authorizeDocument } from "@/lib/server/access";
import { createServiceClient } from "@/lib/supabase/service";

interface Params {
  params: Promise<{ id: string }>;
}

const MAX_FILE_SIZE = 50 * 1024 * 1024;
const storagePath = (id: string) => `${id}/original.pdf`;

type Loaded =
  | { doc: { file_type: string; file_path: string | null; page_count: number | null } }
  | Response;

async function loadDetachedPdf(req: Request, id: string): Promise<Loaded> {
  const access = await authorizeDocument(req, id);
  if (access instanceof Response) return access;

  const supabase = createServiceClient();
  const { data: doc } = await supabase
    .from("documents")
    .select("file_type, file_path, page_count")
    .eq("id", id)
    .maybeSingle();
  if (!doc) return new Response("문서를 찾을 수 없습니다.", { status: 404 });
  if (doc.file_type !== "PDF") return new Response("PDF 문서만 원본을 다시 올릴 수 있습니다.", { status: 400 });
  if (doc.file_path) return new Response("이미 원본이 있는 문서입니다.", { status: 409 });
  return { doc };
}

export async function POST(req: Request, { params }: Params) {
  const { id } = await params;
  const loaded = await loadDetachedPdf(req, id);
  if (loaded instanceof Response) return loaded;

  const body = await req.json().catch(() => null);
  if (typeof body?.fileSize !== "number") return new Response("fileSize가 필요합니다.", { status: 400 });
  if (body.fileSize > MAX_FILE_SIZE) return new Response("파일 크기는 50MB 이하여야 합니다.", { status: 400 });

  const supabase = createServiceClient();
  // 이전에 실패한 시도가 남긴 파일이 있을 수 있어 덮어쓰기를 허용한다
  const { data, error } = await supabase.storage
    .from("documents")
    .createSignedUploadUrl(storagePath(id), { upsert: true });
  if (error || !data) {
    console.error("[reattach] signed url:", error);
    return new Response("업로드 URL 생성에 실패했습니다.", { status: 500 });
  }
  return Response.json({ signedUrl: data.signedUrl });
}

export async function PUT(req: Request, { params }: Params) {
  const { id } = await params;
  const loaded = await loadDetachedPdf(req, id);
  if (loaded instanceof Response) return loaded;

  const path = storagePath(id);
  const supabase = createServiceClient();
  const reject = async (msg: string, status: number) => {
    await supabase.storage.from("documents").remove([path]);
    return new Response(msg, { status });
  };

  const { data: blob, error: dlError } = await supabase.storage.from("documents").download(path);
  if (dlError || !blob) return new Response("업로드된 파일을 찾을 수 없습니다. 다시 시도해주세요.", { status: 400 });

  // 다른 파일을 잘못 고른 경우를 막는다: 학습 결과(페이지 번호)는 원래 파일 기준이다
  let pages: number;
  try {
    const pdf = await getDocumentProxy(new Uint8Array(await blob.arrayBuffer()));
    pages = pdf.numPages;
  } catch {
    return reject("PDF 파일을 읽을 수 없습니다.", 422);
  }
  const expected = loaded.doc.page_count;
  if (expected && pages !== expected) {
    return reject(`원래 문서는 ${expected}페이지인데 올린 파일은 ${pages}페이지예요. 같은 파일인지 확인해주세요.`, 422);
  }

  const { error } = await supabase
    .from("documents")
    .update({ file_path: path, file_uploaded_at: new Date().toISOString() })
    .eq("id", id);
  if (error) {
    console.error("[reattach] update:", error.message);
    return reject("문서에 연결하지 못했습니다.", 500);
  }
  return new Response(null, { status: 204 });
}
