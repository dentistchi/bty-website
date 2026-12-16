import { NextRequest } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { requireUser, unauthenticated } from "@/lib/supabase/route-client";
import { PUSH_BINDING_COOKIE } from "@/domain/push/pushTypes";
import { getPushConfiguration, isPushUuid, safeWebPushEndpoint, validApnsToken } from "@/lib/bty/push/pushConfig.server";
import { validateWebPushKeys } from "@/lib/bty/push/webPushEncryption.server";
import { readPushBinding, revokeCurrentPushBinding } from "@/lib/bty/push/pushBinding.server";
import { pushJson, readPushBody, validPushMutationOrigin } from "@/lib/bty/push/pushApi.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const expected = readPushBinding(req);
  const { user, base } = await requireUser(req);
  if (!user) return unauthenticated(req, base);
  const admin = getSupabaseAdmin();
  if (!admin) return pushJson(req, base, { ok: false }, 503);
  const body = await readPushBody(req);
  if (!body || !isPushUuid(body.installationId) || (body.locale !== "en" && body.locale !== "ko")) return pushJson(req, base, { ok: false, code: "invalid_subscription" }, 400);
  const config = getPushConfiguration();
  let token: string | null = null, environment: string | null = null, endpoint: string | null = null, p256dh: string | null = null, auth: string | null = null;
  if (body.transport === "apns") {
    if (!validApnsToken(body.token) || (body.environment !== "sandbox" && body.environment !== "production")) return pushJson(req, base, { ok: false, code: "invalid_subscription" }, 400);
    if (!config.nativeConfigured) return pushJson(req, base, { ok: false, code: "push_not_configured" }, 503);
    token = body.token.toLowerCase(); environment = body.environment;
  } else if (body.transport === "webpush") {
    const subscription = body.subscription as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | undefined;
    endpoint = safeWebPushEndpoint(subscription?.endpoint);
    p256dh = typeof subscription?.keys?.p256dh === "string" ? subscription.keys.p256dh : null;
    auth = typeof subscription?.keys?.auth === "string" ? subscription.keys.auth : null;
    if (!endpoint || !validateWebPushKeys(p256dh ?? "", auth ?? "")) return pushJson(req, base, { ok: false, code: "invalid_subscription" }, 400);
    if (!config.webConfigured) return pushJson(req, base, { ok: false, code: "push_not_configured" }, 503);
  } else return pushJson(req, base, { ok: false, code: "invalid_subscription" }, 400);
  const { data, error } = await admin.rpc("bty_register_push_subscription", {
    p_actor_user_id: user.id, p_installation_id: body.installationId, p_transport: body.transport,
    p_apns_token: token, p_apns_environment: environment, p_endpoint: endpoint, p_p256dh: p256dh, p_auth: auth, p_locale: body.locale,
    p_expected_binding_id: expected?.installationId === body.installationId ? expected.bindingId : null,
  });
  const row = (Array.isArray(data) ? data[0] : data) as { result?: string; binding_id?: string } | null;
  if (!error && row?.result === "conflict") return pushJson(req, base, { ok: false, code: "binding_conflict" }, 409);
  // A lost database reply does not prove the transaction rolled back. The device must
  // retain that uncertainty until an idempotent retry recovers its binding cookie.
  if (error || !row || row.result === "registered" && !isPushUuid(row.binding_id)) {
    return pushJson(req, base, { ok: false, code: "registration_unknown" }, 503);
  }
  if (row.result !== "registered") return pushJson(req, base, { ok: false, code: "invalid_subscription" }, 400);
  const response = pushJson(req, base, { ok: true });
  response.cookies.set(PUSH_BINDING_COOKIE, `${body.installationId}:${row.binding_id}`, { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 365 * 24 * 3600 });
  return response;
}

export async function DELETE(req: NextRequest) {
  const { user, base } = await requireUser(req);
  if (!user) return unauthenticated(req, base);
  if (!validPushMutationOrigin(req)) return pushJson(req, base, { ok: false }, 403);
  const admin = getSupabaseAdmin();
  if (!admin) return pushJson(req, base, { ok: false }, 503);
  const revoked = await revokeCurrentPushBinding(req, user.id, admin);
  const response = pushJson(req, base, { ok: revoked }, revoked ? 200 : 503);
  if (revoked) response.cookies.set(PUSH_BINDING_COOKIE, "", { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 0 });
  return response;
}
