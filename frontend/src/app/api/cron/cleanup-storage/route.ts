/**
 * Storage retention cron.
 *
 * 업로드 원본은 파싱 직후 extracted_text / page_texts_json 으로 DB에 남는다.
 * 보존 기간이 지난 원본을 Storage에서 지우고 file_path 를 NULL 로 표시해
 * Free plan 스토리지 한도(1GB) 초과를 막는다.
 *
 * Vercel Cron 이 Authorization: Bearer $CRON_SECRET 으로 호출한다.
 */
import { createServiceClient } from "@/lib/supabase/service";

const DEFAULT_RETENTION_DAYS = 60; // 약 두 달 (한 학기 중간·기말 주기)
const BATCH_SIZE = 200;

export const maxDuration = 60;

async function cleanup() {
  const days = Number(process.env.STORAGE_RETENTION_DAYS) || DEFAULT_RETENTION_DAYS;
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const supabase = createServiceClient();

  const { data: stale, error: queryError } = await supabase
    .from("documents")
    .select("id, file_path")
    .not("file_path", "is", null)
    // 문서 생성일이 아니라 원본이 올라간 때 기준 — 원본을 다시 올린 문서가 바로 지워지지 않게 (migration 013)
    .lt("file_uploaded_at", cutoff)
    .limit(BATCH_SIZE);

  if (queryError) {
    console.error("Retention query error:", queryError);
    return Response.json({ error: queryError.message }, { status: 500 });
  }

  if (!stale || stale.length === 0) {
    return Response.json({ cutoff, retentionDays: days, removed: 0 });
  }

  const paths = stale.map((d) => d.file_path as string);
  const { error: removeError } = await supabase.storage.from("documents").remove(paths);

  if (removeError) {
    // 지우지 못했으면 file_path 를 남겨둬 다음 실행에서 다시 시도한다.
    console.error("Retention remove error:", removeError);
    return Response.json({ error: removeError.message }, { status: 500 });
  }

  const { error: updateError } = await supabase
    .from("documents")
    .update({ file_path: null })
    .in("id", stale.map((d) => d.id));

  if (updateError) {
    console.error("Retention update error:", updateError);
    return Response.json({ error: updateError.message }, { status: 500 });
  }

  return Response.json({
    cutoff,
    retentionDays: days,
    removed: paths.length,
    // 한 번에 BATCH_SIZE 까지만 처리 — 가득 찼으면 다음 실행에서 이어서 정리된다.
    hasMore: paths.length === BATCH_SIZE,
  });
}

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return new Response("CRON_SECRET is not configured", { status: 500 });
  if (req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  return cleanup();
}
