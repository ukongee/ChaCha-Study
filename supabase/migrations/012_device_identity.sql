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

NOTIFY pgrst, 'reload schema';
