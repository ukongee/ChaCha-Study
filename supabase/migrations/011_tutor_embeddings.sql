-- ============================================================
-- 011_tutor_embeddings.sql
-- AI 튜터 큰 문서 검색을 게이트웨이 임베딩(qwen3.7-text-embedding, 1024차원)으로 되살린다.
--
-- 1. 예전 HuggingFace 시절 벡터는 다른 모델이라 섞이면 검색이 망가진다 → 비운다.
--    (청크는 다음 질문 때 새 모델로 자동 재생성된다)
-- 2. ivfflat 인덱스 제거: 문서 하나(수십~수백 청크) 안에서만 찾는 쿼리라 인덱스가 필요 없고,
--    ivfflat은 빈 테이블에서 만든 중심점 + document_id 후필터 때문에 결과를 놓칠 수 있다.
--    document_id btree 인덱스로 거른 뒤 정확 거리 계산이 더 정확하고 충분히 빠르다.
-- 여러 번 실행해도 안전하다.
-- ============================================================

DELETE FROM document_chunks;

DROP INDEX IF EXISTS document_chunks_embedding_idx;
CREATE INDEX IF NOT EXISTS document_chunks_document_id_idx ON document_chunks (document_id);

NOTIFY pgrst, 'reload schema';
