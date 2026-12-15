import { NextRequest } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { requireUser, unauthenticated } from "@/lib/supabase/route-client";
import { getPushConfiguration } from "@/lib/bty/push/pushConfig.server";
import { readPushSettings } from "@/lib/bty/push/pushBinding.server";
import { pushJson, readPushBody } from "@/lib/bty/push/pushApi.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const { user, base } = await requireUser(req);
  if (!user) return unauthenticated(req, base);
  const admin = getSupabaseAdmin();
  if (!admin) return pushJson(req, base, { ok: false }, 503);
  const settings = await readPushSettings(admin, user.id, req);
  if (!settings) return pushJson(req, base, { ok: false }, 503);
  const config = getPushConfiguration();
  return pushJson(req, base, { ok: true, configured: { native: config.nativeConfigured, web: config.webConfigured }, ...settings });
}

export async function PUT(req: NextRequest) {
  const { user, base } = await requireUser(req);
  if (!user) return unauthenticated(req, base);
  const admin = getSupabaseAdmin();
  if (!admin) return pushJson(req, base, { ok: false }, 503);
  const body = await readPushBody(req);
  if (!body || Object.keys(body).length !== 4 || !["enabled", "saved", "requests", "replies"].every(key => typeof body[key] === "boolean")) return pushJson(req, base, { ok: false, code: "invalid_preferences" }, 400);
  const { data, error } = await admin.rpc("bty_set_push_preferences", { p_actor_user_id: user.id, p_enabled: body.enabled, p_saved: body.saved, p_requests: body.requests, p_replies: body.replies });
  const row = (Array.isArray(data) ? data[0] : data) as { result?: string } | null;
  return row?.result === "updated" && !error ? pushJson(req, base, { ok: true }) : pushJson(req, base, { ok: false }, 503);
}
