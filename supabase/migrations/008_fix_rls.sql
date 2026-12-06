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
