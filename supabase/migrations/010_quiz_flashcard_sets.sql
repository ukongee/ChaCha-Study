-- ============================================================
-- 010_quiz_flashcard_sets.sql
-- 퀴즈/플래시카드 세트 테이블.
-- 원래 frontend/supabase/migrations/20240101_quiz_flashcard_sets.sql 에만 있어서
-- 새 Supabase 프로젝트(setup_fresh_supabase.sql)에는 빠져 있었다 → /rest/v1/quiz_sets 404.
-- 여러 번 실행해도 안전하다.
-- ============================================================

CREATE TABLE IF NOT EXISTS quiz_sets (
  id           uuid        DEFAULT gen_random_uuid() PRIMARY KEY,
  document_id  uuid        NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  title        text        NOT NULL DEFAULT '퀴즈 세트',
  config_json  text        NOT NULL DEFAULT '{}',
  content_json text        NOT NULL,
  created_at   timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS quiz_sets_document_id_idx ON quiz_sets(document_id);

CREATE TABLE IF NOT EXISTS flashcard_sets (
  id           uuid        DEFAULT gen_random_uuid() PRIMARY KEY,
  document_id  uuid        NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  title        text        NOT NULL DEFAULT '플래시카드 세트',
  config_json  text        NOT NULL DEFAULT '{}',
  content_json text        NOT NULL,
  created_at   timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS flashcard_sets_document_id_idx ON flashcard_sets(document_id);

-- 서버(service role)만 접근. 브라우저 직접 접근 차단.
ALTER TABLE quiz_sets      ENABLE ROW LEVEL SECURITY;
ALTER TABLE flashcard_sets ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "no direct client access" ON quiz_sets;
DROP POLICY IF EXISTS "no direct client access" ON flashcard_sets;
CREATE POLICY "no direct client access" ON quiz_sets      FOR ALL USING (false);
CREATE POLICY "no direct client access" ON flashcard_sets FOR ALL USING (false);

-- PostgREST 스키마 캐시 갱신 (테이블을 만든 직후 404가 계속 나는 것 방지)
NOTIFY pgrst, 'reload schema';
