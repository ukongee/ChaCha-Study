-- ============================================================
-- Storage retention
--
-- 원본 파일(PDF/PPT)은 파싱 직후 extracted_text / page_texts_json 으로
-- DB에 남으므로, 일정 기간이 지나면 Storage에서 지워 용량을 회수한다.
-- 파일이 지워진 문서는 file_path = NULL 로 표시한다.
--   - /api/documents/[id]/file-url  → 404 (PDF 뷰어는 fallback UI로 degrade)
--   - /api/ai/[documentId]/summary  → Vision fallback 건너뜀 (텍스트 요약은 정상)
-- ============================================================

-- file_path 는 더 이상 필수가 아니다 (NULL = 원본 회수됨)
ALTER TABLE documents ALTER COLUMN file_path DROP NOT NULL;

-- 정리 대상(원본이 아직 남아 있는 오래된 문서) 조회용
CREATE INDEX IF NOT EXISTS documents_retention_idx
  ON documents (created_at)
  WHERE file_path IS NOT NULL;
