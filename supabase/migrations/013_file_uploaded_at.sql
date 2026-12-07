-- ============================================================
-- 원본 파일 업로드 시각
--
-- 보존 기간 정리(cron)는 "원본이 Storage에 올라간 때"를 기준으로 해야 한다.
-- created_at 기준이면, 원본이 지워진 오래된 문서에 PDF를 다시 붙였을 때
-- 그날 밤 바로 다시 지워진다.
--   - 새 업로드: DEFAULT now()
--   - 원본 다시 올리기(/api/documents/[id]/reattach): now()로 갱신
--   - 기존 문서: created_at으로 채운다
-- ============================================================

-- 기본값 없이 추가 → 기존 행만 created_at으로 채움 → 이후 새 행은 now() (다시 실행해도 안전)
ALTER TABLE documents ADD COLUMN IF NOT EXISTS file_uploaded_at timestamptz;
UPDATE documents SET file_uploaded_at = created_at WHERE file_uploaded_at IS NULL;
ALTER TABLE documents ALTER COLUMN file_uploaded_at SET DEFAULT now();

DROP INDEX IF EXISTS documents_retention_idx;
CREATE INDEX IF NOT EXISTS documents_retention_idx
  ON documents (file_uploaded_at)
  WHERE file_path IS NOT NULL;

NOTIFY pgrst, 'reload schema';
