-- ============================================================
-- ChaCha Study — 새 Supabase 프로젝트 초기 세팅 (통합본)
--
-- supabase/migrations/001~009 를 순서대로 합친 파일이다.
-- 새 프로젝트의 SQL Editor 에 전체를 붙여넣고 한 번 실행하면
-- 테이블 + RLS + storage 'documents' 버킷까지 모두 생성된다.
--
-- 실행 후 확인: Storage 메뉴에 'documents' 버킷(private)이 보여야 한다.
-- ============================================================

-- 007 의 user_sessions.token 기본값이 gen_random_bytes() 를 쓴다.
-- Supabase 는 pgcrypto 가 기본 활성화지만 명시적으로 켜 둔다.
create extension if not exists pgcrypto;


-- ────────────────────────────────────────────────────────────
-- 001_initial.sql
-- ────────────────────────────────────────────────────────────
-- ============================================================
-- ChaCha Study - Supabase Schema
-- Embedding: bge-m3 (1024 dims)
-- ============================================================

-- pgvector extension
create extension if not exists vector;

-- ============================================================
-- Profiles (auth.users 확장)
-- ============================================================
create table profiles (
  id         uuid references auth.users on delete cascade primary key,
  email      text,
  name       text,
  department text,
  created_at timestamptz default now()
);

-- ============================================================
-- Documents
-- ============================================================
create table documents (
  id                    uuid default gen_random_uuid() primary key,
  user_id               uuid references auth.users on delete cascade not null,
  original_file_name    text not null,
  file_path             text not null,                          -- Supabase Storage path
  file_type             text not null check (file_type in ('PDF', 'PPT', 'PPTX')),
  extracted_text        text,
  page_count            int  default 0,
  file_size             bigint default 0,
  cached_summary_json   text,
  page_texts_json       text,                                   -- JSON array of per-page texts
  embedding_status      text default 'pending'
                          check (embedding_status in ('pending','processing','done','failed')),
  created_at            timestamptz default now()
);

-- ============================================================
-- Document Chunks (RAG용)
-- bge-m3: 1024차원
-- ============================================================
create table document_chunks (
  id            uuid default gen_random_uuid() primary key,
  document_id   uuid references documents on delete cascade not null,
  content       text    not null,          -- 제목 포함된 청크 본문
  chunk_index   int     not null,
  page_number   int,                       -- 시작 페이지
  section_title text,                      -- 소속 섹션 제목
  embedding     vector(1024)               -- bge-m3
);

-- 코사인 유사도 검색 인덱스
create index document_chunks_embedding_idx
  on document_chunks
  using ivfflat (embedding vector_cosine_ops)
  with (lists = 100);

create index document_chunks_document_id_idx
  on document_chunks (document_id);

-- ============================================================
-- Chat Messages
-- ============================================================
create table chat_messages (
  id          uuid default gen_random_uuid() primary key,
  document_id uuid references documents on delete cascade not null,
  role        text not null check (role in ('user', 'assistant')),
  content     text not null,
  sources     jsonb,                       -- [{page, section_title, excerpt}]
  created_at  timestamptz default now()
);

-- ============================================================
-- Community Posts
-- ============================================================
create table posts (
  id         uuid default gen_random_uuid() primary key,
  user_id    uuid references auth.users on delete cascade not null,
  title      text not null,
  content    text not null,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create table post_comments (
  id         uuid default gen_random_uuid() primary key,
  post_id    uuid references posts on delete cascade not null,
  user_id    uuid references auth.users on delete cascade not null,
  content    text not null,
  created_at timestamptz default now()
);

-- ============================================================
-- Course Reviews
-- ============================================================
create table course_reviews (
  id          uuid default gen_random_uuid() primary key,
  user_id     uuid references auth.users on delete cascade not null,
  course_name text not null,
  professor   text,
  rating      int  check (rating between 1 and 5),
  difficulty  text check (difficulty in ('EASY', 'MEDIUM', 'HARD')),
  exam_type   text,
  content     text,
  created_at  timestamptz default now()
);

-- ============================================================
-- RLS 활성화
-- ============================================================
alter table profiles        enable row level security;
alter table documents       enable row level security;
alter table document_chunks enable row level security;
alter table chat_messages   enable row level security;
alter table posts            enable row level security;
alter table post_comments    enable row level security;
alter table course_reviews  enable row level security;

-- ============================================================
-- RLS 정책
-- ============================================================

-- profiles: 본인만
create policy "profiles: own" on profiles
  for all using (auth.uid() = id);

-- documents: 본인만
create policy "documents: own" on documents
  for all using (auth.uid() = user_id);

-- chunks: 본인 문서만
create policy "chunks: own document" on document_chunks
  for all using (
    document_id in (select id from documents where user_id = auth.uid())
  );

-- chat: 본인 문서만
create policy "chat: own document" on chat_messages
  for all using (
    document_id in (select id from documents where user_id = auth.uid())
  );

-- posts: 인증된 사용자 전체 읽기, 본인만 쓰기
create policy "posts: read" on posts
  for select using (auth.uid() is not null);
create policy "posts: insert" on posts
  for insert with check (auth.uid() = user_id);
create policy "posts: update" on posts
  for update using (auth.uid() = user_id);
create policy "posts: delete" on posts
  for delete using (auth.uid() = user_id);

-- comments: 읽기 공개, 쓰기 본인
create policy "comments: read" on post_comments
  for select using (auth.uid() is not null);
create policy "comments: insert" on post_comments
  for insert with check (auth.uid() = user_id);
create policy "comments: delete" on post_comments
  for delete using (auth.uid() = user_id);

-- reviews: 읽기 공개, 쓰기 본인
create policy "reviews: read" on course_reviews
  for select using (auth.uid() is not null);
create policy "reviews: insert" on course_reviews
  for insert with check (auth.uid() = user_id);
create policy "reviews: delete" on course_reviews
  for delete using (auth.uid() = user_id);

-- ============================================================
-- RAG: 2단계 검색 함수
-- 1단계: cosine similarity로 top_k 후보 검색
-- reranker는 API route에서 처리 후 이 함수로 최종 저장
-- ============================================================
create or replace function match_document_chunks(
  query_embedding   vector(1024),
  match_document_id uuid,
  match_count       int  default 15,       -- 1단계: 넓게 검색
  match_threshold   float default 0.3
)
returns table (
  id            uuid,
  content       text,
  chunk_index   int,
  page_number   int,
  section_title text,
  similarity    float
)
language sql stable
as $$
  select
    id,
    content,
    chunk_index,
    page_number,
    section_title,
    1 - (embedding <=> query_embedding) as similarity
  from document_chunks
  where document_id = match_document_id
    and 1 - (embedding <=> query_embedding) > match_threshold
  order by embedding <=> query_embedding
  limit match_count;
$$;

-- ============================================================
-- 신규 유저 profile 자동 생성 트리거
-- ============================================================
create or replace function public.handle_new_user()
returns trigger
language plpgsql security definer
as $$
begin
  insert into public.profiles (id, email, name)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data->>'name', split_part(new.email, '@', 1))
  );
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ============================================================
-- Storage bucket
-- ============================================================
insert into storage.buckets (id, name, public)
values ('documents', 'documents', false)
on conflict do nothing;

-- storage RLS: 본인 파일만
create policy "storage: own upload" on storage.objects
  for insert with check (
    bucket_id = 'documents'
    and auth.uid()::text = (storage.foldername(name))[1]
  );

create policy "storage: own read" on storage.objects
  for select using (
    bucket_id = 'documents'
    and auth.uid()::text = (storage.foldername(name))[1]
  );

create policy "storage: own delete" on storage.objects
  for delete using (
    bucket_id = 'documents'
    and auth.uid()::text = (storage.foldername(name))[1]
  );


-- ────────────────────────────────────────────────────────────
-- 002_byok_refactor.sql
-- ────────────────────────────────────────────────────────────
-- ============================================================
-- 002_byok_refactor.sql
-- BYOK (Bring Your Own Key) refactor — no auth, no user_id
-- Run this AFTER 001_initial.sql
-- ============================================================

-- Drop community/review/profile tables (no longer needed)
drop table if exists post_comments cascade;
drop table if exists posts cascade;
drop table if exists course_reviews cascade;
drop table if exists profiles cascade;

-- Drop trigger + function for auto profile creation
drop trigger if exists on_auth_user_created on auth.users;
drop function if exists public.handle_new_user();

-- ── Drop user_id-dependent policies before removing the column ──
drop policy if exists "documents: own" on documents;
drop policy if exists "chunks: own document" on document_chunks;
drop policy if exists "chat: own document" on chat_messages;

-- ── documents: remove user_id ───────────────────────────────
alter table documents drop constraint if exists documents_user_id_fkey;
alter table documents drop column if exists user_id;

-- ── chat_messages: remove user_id ownership check ──────────
-- (already no user_id column, just document_id)

-- ── generated_contents: cache for AI study tabs ────────────
create table if not exists generated_contents (
  id            uuid default gen_random_uuid() primary key,
  document_id   uuid references documents on delete cascade not null,
  content_type  text not null check (content_type in (
                  'summary', 'quiz', 'flashcards', 'mindmap',
                  'memorize', 'concepts'
                )),
  content_json  text not null,
  created_at    timestamptz default now(),
  unique (document_id, content_type)
);

-- ── notes: editable user notes per document ─────────────────
create table if not exists notes (
  id           uuid default gen_random_uuid() primary key,
  document_id  uuid references documents on delete cascade not null unique,
  content      text not null default '',
  updated_at   timestamptz default now()
);

-- ── Remove all old RLS policies (auth-based) ────────────────
-- documents
drop policy if exists "documents: own" on documents;
-- chunks
drop policy if exists "chunks: own document" on document_chunks;
-- chat
drop policy if exists "chat: own document" on chat_messages;
-- storage
drop policy if exists "storage: own upload" on storage.objects;
drop policy if exists "storage: own read" on storage.objects;
drop policy if exists "storage: own delete" on storage.objects;

-- ── Disable RLS (server uses service role key — bypasses RLS anyway) ──
alter table documents       disable row level security;
alter table document_chunks disable row level security;
alter table chat_messages   disable row level security;

-- ── Enable RLS on new tables but keep open (service role bypasses) ──
-- generated_contents and notes use service role on server, no client access
alter table generated_contents enable row level security;
alter table notes              enable row level security;

-- Block direct browser client access (all access goes through API routes with service role)
create policy "no direct client access" on generated_contents
  for all using (false);

create policy "no direct client access" on notes
  for all using (false);

-- ── Storage: open upload/read/delete (no user check) ────────
create policy "storage: public upload" on storage.objects
  for insert with check (bucket_id = 'documents');

create policy "storage: public read" on storage.objects
  for select using (bucket_id = 'documents');

create policy "storage: public delete" on storage.objects
  for delete using (bucket_id = 'documents');


-- ────────────────────────────────────────────────────────────
-- 003_add_content_types.sql
-- ────────────────────────────────────────────────────────────
-- ── Migration 003: content_type CHECK 제약 확장 ─────────────────────────────
--
-- 추가 항목:
--   exam-points  (시험 포인트 탭)
--   wiki         (AI Tutor 학습용 Wiki)
--
-- 기존 제약을 제거하고 새 제약으로 교체합니다.
-- (PostgreSQL은 CHECK 제약을 ALTER로 직접 수정할 수 없으므로 drop → add)

alter table generated_contents
  drop constraint if exists generated_contents_content_type_check;

alter table generated_contents
  add constraint generated_contents_content_type_check
  check (content_type in (
    'summary',
    'quiz',
    'flashcards',
    'mindmap',
    'memorize',
    'concepts',
    'exam-points',
    'wiki'
  ));


-- ────────────────────────────────────────────────────────────
-- 004_api_key_hash.sql
-- ────────────────────────────────────────────────────────────
-- ============================================================
-- 004_api_key_hash.sql
-- Add api_key_hash to documents for per-user isolation (BYOK)
-- ============================================================

alter table documents add column if not exists api_key_hash text;

create index if not exists documents_api_key_hash_idx on documents (api_key_hash);


-- ────────────────────────────────────────────────────────────
-- 005_device_id.sql
-- ────────────────────────────────────────────────────────────
-- ============================================================
-- 005_device_id.sql
-- Replace api_key_hash with device_id for user identification.
-- device_id is a client-generated UUID stored in localStorage,
-- independent of the API key.
-- ============================================================

alter table documents add column if not exists device_id text;

create index if not exists documents_device_id_idx on documents (device_id);


-- ────────────────────────────────────────────────────────────
-- 006_user_id.sql
-- ────────────────────────────────────────────────────────────
-- ============================================================
-- 006_user_id.sql
-- Proper user identity: users table + api_key → user_id mapping.
-- Existing documents (api_key_hash) are migrated to user_id so
-- no data is lost when users re-enter their API key.
-- ============================================================

-- 1. Users table
CREATE TABLE IF NOT EXISTS users (
  id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL    DEFAULT now()
);

-- 2. API key → user mapping (many keys per user possible)
CREATE TABLE IF NOT EXISTS user_api_keys (
  key_hash   text        PRIMARY KEY,
  user_id    uuid        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 3. Link documents to users
ALTER TABLE documents ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS documents_user_id_idx ON documents(user_id);

-- 4. Migrate existing documents:
--    Each unique api_key_hash → one new user → update all matching documents
DO $$
DECLARE
  r            RECORD;
  new_user_id  uuid;
BEGIN
  FOR r IN
    SELECT DISTINCT api_key_hash
    FROM documents
    WHERE api_key_hash IS NOT NULL
      AND user_id IS NULL
  LOOP
    INSERT INTO users (id) VALUES (gen_random_uuid()) RETURNING id INTO new_user_id;

    INSERT INTO user_api_keys (key_hash, user_id)
    VALUES (r.api_key_hash, new_user_id)
    ON CONFLICT (key_hash) DO NOTHING;

    UPDATE documents
    SET user_id = new_user_id
    WHERE api_key_hash = r.api_key_hash
      AND user_id IS NULL;
  END LOOP;
END $$;


-- ────────────────────────────────────────────────────────────
-- 007_user_sessions.sql
-- ────────────────────────────────────────────────────────────
-- ============================================================
-- 007_user_sessions.sql
-- Server-issued session tokens for secure key-merge support.
-- The client NEVER sends user_id — only api_key + session_token.
-- Server resolves user_id internally from api_key every request.
-- ============================================================

CREATE TABLE IF NOT EXISTS user_sessions (
  token        text        PRIMARY KEY DEFAULT encode(gen_random_bytes(32), 'hex'),
  user_id      uuid        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS user_sessions_user_id_idx ON user_sessions(user_id);


-- ────────────────────────────────────────────────────────────
-- 008_fix_rls.sql
-- ────────────────────────────────────────────────────────────
-- ============================================================
-- 008_fix_rls.sql
-- Fix Supabase security warnings:
--   1. rls_disabled_in_public  → enable RLS on documents/chunks/chat
--   2. sensitive_columns_exposed → enable RLS on users/user_api_keys/user_sessions
--
-- All DB access goes through API Routes using the service role key,
-- which bypasses RLS entirely. These policies only block direct
-- anon/browser client access.
-- ============================================================

-- ── Re-enable RLS on tables disabled by 002_byok_refactor ──
ALTER TABLE documents       ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_messages   ENABLE ROW LEVEL SECURITY;

-- Block direct client access (service role bypasses this)
CREATE POLICY "no direct client access" ON documents
  FOR ALL USING (false);

CREATE POLICY "no direct client access" ON document_chunks
  FOR ALL USING (false);

CREATE POLICY "no direct client access" ON chat_messages
  FOR ALL USING (false);

-- ── Enable RLS on new tables added by 006 and 007 ──
ALTER TABLE users            ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_api_keys    ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_sessions    ENABLE ROW LEVEL SECURITY;

CREATE POLICY "no direct client access" ON users
  FOR ALL USING (false);

CREATE POLICY "no direct client access" ON user_api_keys
  FOR ALL USING (false);

CREATE POLICY "no direct client access" ON user_sessions
  FOR ALL USING (false);


-- ────────────────────────────────────────────────────────────
-- 009_storage_retention.sql
-- ────────────────────────────────────────────────────────────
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



-- ────────────────────────────────────────────────────────────
-- 010_quiz_flashcard_sets.sql
-- ────────────────────────────────────────────────────────────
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


-- ────────────────────────────────────────────────────────────
-- 011_tutor_embeddings.sql
-- ────────────────────────────────────────────────────────────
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


-- ────────────────────────────────────────────────────────────
-- 012_device_identity.sql
-- ────────────────────────────────────────────────────────────
-- ============================================================
-- 012_device_identity.sql
-- Make device_id the primary identity anchor.
--
-- Problem: identity was resolved from the API key hash, so when a
-- user regenerated their CNU AI key they got a brand-new user_id and
-- lost access to their existing documents.
--
-- Fix: bind identity to a persistent client-generated device_id
-- (localStorage UUID, independent of the key). The key becomes a
-- credential only. Changing the key on the same browser keeps the
-- same user_id, so no data is lost.
-- ============================================================

-- device_id → user mapping (one user can have many devices)
CREATE TABLE IF NOT EXISTS user_devices (
  device_id  text        PRIMARY KEY,
  user_id    uuid        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS user_devices_user_id_idx ON user_devices(user_id);

-- 다른 테이블과 같이 브라우저(anon 키) 직접 접근을 막는다. 서버는 service role이라 RLS를 우회한다.
-- (RLS가 꺼져 있으면 anon 키로 기기↔사용자 매핑을 읽고, 내 기기를 남의 user_id에 묶을 수 있다)
ALTER TABLE user_devices ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "no direct client access" ON user_devices;
CREATE POLICY "no direct client access" ON user_devices FOR ALL USING (false);

-- ============================================================
-- 013_file_uploaded_at.sql
-- ============================================================
ALTER TABLE documents ADD COLUMN IF NOT EXISTS file_uploaded_at timestamptz DEFAULT now();
DROP INDEX IF EXISTS documents_retention_idx;
CREATE INDEX IF NOT EXISTS documents_retention_idx
  ON documents (file_uploaded_at)
  WHERE file_path IS NOT NULL;

NOTIFY pgrst, 'reload schema';
