import { NextRequest } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { requireUser, unauthenticated } from "@/lib/supabase/route-client";
import { isPushUuid } from "@/lib/bty/push/pushConfig.server";
import { pushJson } from "@/lib/bty/push/pushApi.server";
import type { PushDestination } from "@/domain/push/pushTypes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { user, base } = await requireUser(req);
  if (!user) return unauthenticated(req, base);
  const admin = getSupabaseAdmin();
  if (!admin) return pushJson(req, base, { ok: false }, 503);
  const { id } = await ctx.params;
  if (!isPushUuid(id)) return pushJson(req, base, { ok: false, code: "not_found" }, 404);
  const { data, error } = await admin.rpc("bty_get_push_notification", { p_actor_user_id: user.id, p_event_id: id });
  const row = (Array.isArray(data) ? data[0] : data) as { result?: string; kind?: string; capture_id?: string; announcement_id?: string; role?: string; locale?: string } | null;
  if (error) return pushJson(req, base, { ok: false }, 503);
  if (row?.result !== "found") return pushJson(req, base, { ok: false, code: "not_found" }, 404);
  let destination: PushDestination;
  if (row.kind === "saved_reminder" && isPushUuid(row.capture_id)) destination = { kind: "saved", captureId: row.capture_id };
  else if (["track_request", "track_response", "track_reply"].includes(row.kind ?? "") && isPushUuid(row.announcement_id) && (row.role === "recipient" || row.role === "host")) destination = { kind: "announcement", announcementId: row.announcement_id, role: row.role };
  else return pushJson(req, base, { ok: false, code: "not_found" }, 404);
  return pushJson(req, base, { ok: true, destination, locale: row.locale === "ko" ? "ko" : "en" });
}
