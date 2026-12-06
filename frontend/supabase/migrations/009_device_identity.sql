-- ============================================================
-- 009_device_identity.sql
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
