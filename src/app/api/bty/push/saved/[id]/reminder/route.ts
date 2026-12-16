import { NextRequest, NextResponse } from "next/server";
import { copyCookiesAndDebug, requireUser, unauthenticated } from "@/lib/supabase/route-client";
import { getSupabaseAdmin } from "@/lib/supabase-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

function reply(base: NextResponse, req: NextRequest, body: unknown, status = 200) {
  const response = NextResponse.json(body, { status });
  copyCookiesAndDebug(base, response, req, true);
  return response;
}

function validReminder(value: unknown): value is string | null {
  if (value === null) return true;
  if (typeof value !== "string") return false;
  const iso = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  if (!iso) return false;
  const daysInMonth = new Date(Date.UTC(Number(iso[1]), Number(iso[2]), 0)).getUTCDate();
  if (Number(iso[3]) > daysInMonth) return false;
  const at = Date.parse(value);
  const now = Date.now();
  return Number.isFinite(at) && at > now && at <= now + YEAR_MS;
}

export async function GET(req: NextRequest, context: Context) {
  const { user, base } = await requireUser(req);
  if (!user || user.is_anonymous) return unauthenticated(req, base);
  const { id } = await context.params;
  if (!UUID.test(id)) return reply(base, req, { ok: false, error: "not_found" }, 404);
  const admin = getSupabaseAdmin();
  if (!admin) return reply(base, req, { ok: false, error: "unavailable" }, 503);
  try {
    const { data, error } = await admin.from("bty_action_captures")
      .select("id, saved_reminder_at")
      .eq("user_id", user.id).eq("id", id.toLowerCase()).eq("status", "captured")
      .not("saved_at", "is", null).is("saved_removed_at", null).maybeSingle();
    if (error) return reply(base, req, { ok: false, error: "unavailable" }, 503);
    if (!data) return reply(base, req, { ok: false, error: "not_found" }, 404);
    return reply(base, req, { ok: true, captureId: data.id, remindAt: data.saved_reminder_at ?? null });
  } catch {
    return reply(base, req, { ok: false, error: "unavailable" }, 503);
  }
}

export async function POST(req: NextRequest, context: Context) {
  const { user, base } = await requireUser(req);
  if (!user || user.is_anonymous) return unauthenticated(req, base);
  const { id } = await context.params;
  if (!UUID.test(id)) return reply(base, req, { ok: false, error: "not_found" }, 404);
  const body = await req.json().catch(() => null) as { remindAt?: unknown } | null;
  if (!validReminder(body?.remindAt)) return reply(base, req, { ok: false, error: "invalid_time" }, 400);
  const admin = getSupabaseAdmin();
  if (!admin) return reply(base, req, { ok: false, error: "unavailable" }, 503);
  try {
    const { data, error } = await admin.rpc("bty_schedule_saved_push_reminder", {
      p_actor_user_id: user.id, p_capture_id: id.toLowerCase(), p_remind_at: body!.remindAt,
    });
    if (error) return reply(base, req, { ok: false, error: "unavailable" }, 503);
    const row = Array.isArray(data) ? data[0] : data;
    if (row?.result === "not_found") return reply(base, req, { ok: false, error: "not_found" }, 404);
    if (row?.result === "invalid_time") return reply(base, req, { ok: false, error: "invalid_time" }, 400);
    if (row?.result !== "scheduled" && row?.result !== "cancelled") return reply(base, req, { ok: false, error: "unavailable" }, 503);
    return reply(base, req, { ok: true, remindAt: row.remind_at ?? null });
  } catch {
    return reply(base, req, { ok: false, error: "unavailable" }, 503);
  }
}
