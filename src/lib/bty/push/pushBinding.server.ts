import type { SupabaseClient } from "@supabase/supabase-js";
import type { NextRequest } from "next/server";
import { PUSH_BINDING_COOKIE, type PushPreferences } from "@/domain/push/pushTypes";
import { isPushUuid } from "./pushConfig.server";

const one = <T,>(data: unknown): T | null => (Array.isArray(data) ? data[0] : data) as T | null;

export function readPushBinding(req: NextRequest): { installationId: string; bindingId: string } | null {
  const raw = req.cookies.get(PUSH_BINDING_COOKIE)?.value ?? "";
  const parts = raw.split(":");
  return parts.length === 2 && isPushUuid(parts[0]) && isPushUuid(parts[1]) ? { installationId: parts[0], bindingId: parts[1] } : null;
}

/** Logout retries are idempotent; a cookie is never authority over another account's device. */
export async function revokeCurrentPushBinding(req: NextRequest, userId: string, admin: SupabaseClient): Promise<boolean> {
  const binding = readPushBinding(req);
  if (!binding) return true;
  try {
    const { data, error } = await admin.rpc("bty_revoke_push_subscription", {
      p_actor_user_id: userId, p_installation_id: binding.installationId, p_binding_id: binding.bindingId,
    });
    const row = one<{ result?: string }>(data);
    return !error && (row?.result === "revoked" || row?.result === "not_found");
  } catch { return false; }
}

export async function readPushSettings(admin: SupabaseClient, userId: string, req: NextRequest): Promise<{ preferences: PushPreferences; currentDeviceRegistered: boolean } | null> {
  const { data, error } = await admin.from("bty_push_preferences").select("enabled, saved, requests, replies").eq("user_id", userId).maybeSingle<PushPreferences>();
  if (error) return null;
  const preferences = data ?? { enabled: false, saved: false, requests: false, replies: false };
  const binding = readPushBinding(req);
  if (!binding) return { preferences, currentDeviceRegistered: false };
  const { data: device, error: deviceError } = await admin.from("bty_push_subscriptions")
    .select("id").eq("user_id", userId).eq("installation_id", binding.installationId).eq("binding_id", binding.bindingId).is("revoked_at", null).maybeSingle<{ id: string }>();
  return deviceError ? null : { preferences, currentDeviceRegistered: Boolean(device) };
}
