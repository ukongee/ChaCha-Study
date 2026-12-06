/**
 * Server-side user resolution — the single source of truth for identity.
 *
 * Identity is anchored on device_id (a persistent client-generated UUID in
 * localStorage), NOT on the API key. The API key is only a credential.
 * This means a user who regenerates their CNU AI key on the same browser
 * keeps the same user_id and never loses their documents.
 *
 * Resolution order:
 * 1. x-ai-api-key header missing or invalid format → null (401)
 * 2. If x-device-id maps to a user (user_devices) → that user wins.
 *    The current key is linked to that user (first-write-wins) for the
 *    legacy api_key fallback, then we return.
 * 3. Otherwise resolve the user from the API key hash:
 *    user_api_keys → documents.api_key_hash (legacy) → create new user.
 * 4. Bind the device to the resolved user so future key changes on this
 *    device keep the same identity.
 *
 * The client NEVER sends user_id — it cannot be spoofed. device_id only
 * grants access to that device's own data (a random UUID acting like the
 * existing document-UUID access-token model).
 */
import { createHash } from "crypto";
import { createServiceClient } from "@/lib/supabase/service";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Supabase = any;

export function hashApiKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

export interface UserContext {
  userId: string;
  keyHash: string;
}

/** Minimum sanity check — avoids creating users for obviously garbage keys. */
function isValidKeyFormat(key: string): boolean {
  return key.length >= 16 && key.length <= 512 && /^[\x20-\x7E]+$/.test(key);
}

/** Reads and validates the client device id header. Returns null if absent/malformed. */
export function readDeviceId(req: Request): string | null {
  const id = req.headers.get("x-device-id");
  if (!id || !/^[A-Za-z0-9-]{8,64}$/.test(id)) return null;
  return id;
}

/** Links a key to a user WITHOUT overwriting an existing mapping (first-write-wins). */
async function linkKey(supabase: Supabase, keyHash: string, userId: string): Promise<void> {
  const { error } = await supabase
    .from("user_api_keys")
    .upsert({ key_hash: keyHash, user_id: userId }, { onConflict: "key_hash", ignoreDuplicates: true });
  if (error) console.error("[resolveUser] linkKey:", error.message);
}

/** Binds a device to a user (idempotent). Silently degrades if the table is missing. */
async function bindDevice(supabase: Supabase, deviceId: string, userId: string): Promise<void> {
  const { error } = await supabase
    .from("user_devices")
    .upsert({ device_id: deviceId, user_id: userId }, { onConflict: "device_id", ignoreDuplicates: true });
  if (error) console.error("[resolveUser] bindDevice:", error.message);
}

/**
 * Resolves a user id from the API key hash alone:
 *   user_api_keys → documents.api_key_hash (legacy) → create new user.
 * Race-condition safe on concurrent first-sight of the same key.
 */
async function resolveUserIdByKey(supabase: Supabase, keyHash: string): Promise<string | null> {
  // ── Step 1: known key ────────────────────────────────────────────────
  const { data: knownKey, error: keyErr } = await supabase
    .from("user_api_keys")
    .select("user_id")
    .eq("key_hash", keyHash)
    .maybeSingle();

  if (keyErr) console.error("[resolveUser] user_api_keys lookup:", keyErr.message);
  if (knownKey) return knownKey.user_id;

  // ── Step 2: legacy fallback ──────────────────────────────────────────
  const { data: legacyDoc, error: legacyErr } = await supabase
    .from("documents")
    .select("user_id")
    .eq("api_key_hash", keyHash)
    .not("user_id", "is", null)
    .limit(1)
    .maybeSingle();

  if (legacyErr) console.error("[resolveUser] legacy fallback:", legacyErr.message);

  if (legacyDoc?.user_id) {
    await linkKey(supabase, keyHash, legacyDoc.user_id); // skip fallback next time
    return legacyDoc.user_id;
  }

  // ── Step 3: new user (race-condition safe) ───────────────────────────
  const { data: newUser, error: createErr } = await supabase
    .from("users")
    .insert({})
    .select("id")
    .single();

  if (createErr || !newUser) {
    console.error("[resolveUser] user creation:", createErr?.message);
    return null;
  }

  const { error: insertErr } = await supabase
    .from("user_api_keys")
    .insert({ key_hash: keyHash, user_id: newUser.id });

  if (insertErr) {
    // PK conflict: another concurrent request already inserted this key.
    // Re-read the winner's row.
    if (insertErr.code === "23505") {
      const { data: winner } = await supabase
        .from("user_api_keys")
        .select("user_id")
        .eq("key_hash", keyHash)
        .maybeSingle();
      if (winner) return winner.user_id;
    }
    console.error("[resolveUser] key insert:", insertErr.message);
    // Orphaned user — not ideal but non-fatal; return the user we created
    return newUser.id;
  }

  return newUser.id;
}

/**
 * Resolves (or creates) the user for the given request.
 * Returns null if the api_key header is missing or malformed.
 */
export async function resolveUser(req: Request): Promise<UserContext | null> {
  const apiKey = req.headers.get("x-ai-api-key");
  if (!apiKey || !isValidKeyFormat(apiKey)) return null;

  const keyHash = hashApiKey(apiKey);
  const deviceId = readDeviceId(req);
  const supabase = createServiceClient();

  // ── Primary anchor: device_id (survives API key changes) ─────────────
  if (deviceId) {
    const { data: dev, error: devErr } = await supabase
      .from("user_devices")
      .select("user_id")
      .eq("device_id", deviceId)
      .maybeSingle();

    // devErr (e.g. table not yet migrated) → fall through to key-based resolution
    if (devErr) console.error("[resolveUser] user_devices lookup:", devErr.message);

    if (dev) {
      await linkKey(supabase, keyHash, dev.user_id); // keep new key usable for legacy paths
      return { userId: dev.user_id, keyHash };
    }
  }

  // ── Fallback: resolve by API key, then bind this device to the user ──
  const userId = await resolveUserIdByKey(supabase, keyHash);
  if (!userId) return null;

  if (deviceId) await bindDevice(supabase, deviceId, userId);

  return { userId, keyHash };
}

/**
 * Lightweight version — only returns the key hash (no DB calls).
 * Use for routes that still have the legacy api_key_hash column fallback.
 */
export function resolveKeyHash(req: Request): string | null {
  const apiKey = req.headers.get("x-ai-api-key");
  return apiKey ? hashApiKey(apiKey) : null;
}
