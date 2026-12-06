/**
 * Flashcard Set Detail — 특정 플래시카드 세트 조회
 * GET /api/ai/flashcard-sets/[setId]
 */
import { authorizeSet } from "@/lib/server/access";
import { createServiceClient } from "@/lib/supabase/service";

interface Params { params: Promise<{ setId: string }> }

export async function GET(req: Request, { params }: Params) {
  const { setId } = await params;
  const access = await authorizeSet(req, "flashcard_sets", setId);
  if (access instanceof Response) return access;
  const supabase = createServiceClient();

  const { data } = await supabase
    .from("flashcard_sets")
    .select("id, title, config_json, content_json, created_at")
    .eq("id", setId)
    .single();

  if (!data) return new Response("Not found", { status: 404 });

  let flashcards;
  try { flashcards = JSON.parse(data.content_json as string).flashcards; }
  catch { flashcards = []; }

  return Response.json({
    id: data.id,
    title: data.title,
    configJson: data.config_json,
    flashcards,
    createdAt: data.created_at,
  });
}
