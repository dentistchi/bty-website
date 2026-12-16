import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { base64url } from "jose";
import { POST as register, DELETE as revoke } from "./devices/route";
import { GET as settings, PUT as setPreferences } from "./settings/route";
import { GET as configuration } from "./config/route";
import { GET as notification } from "./notifications/[id]/route";
import { revokeCurrentPushBinding } from "@/lib/bty/push/pushBinding.server";

const mocks = vi.hoisted(() => ({ requireUser: vi.fn(), getAdmin: vi.fn(), rpc: vi.fn(), copyCookies: vi.fn() }));
vi.mock("@/lib/supabase-admin", () => ({ getSupabaseAdmin: mocks.getAdmin }));
vi.mock("@/lib/supabase/route-client", () => ({ requireUser: mocks.requireUser, unauthenticated: () => NextResponse.json({ ok: false }, { status: 401 }), copyCookiesAndDebug: mocks.copyCookies }));

const USER = "a0000000-0000-4000-8000-000000000001";
const INSTALL = "a0000000-0000-4000-8000-000000000002";
const BINDING = "a0000000-0000-4000-8000-000000000003";
const EVENT = "a0000000-0000-4000-8000-000000000004";
const RESOURCE = "a0000000-0000-4000-8000-000000000005";
const token = "ab".repeat(32);
let webKeys: { p256dh: string; auth: string };
let queries: { table: string; filters: [string, unknown][] }[];
let preferences: unknown;
let device: unknown;
let dbError: { code: string } | null;
let admin: { rpc: typeof mocks.rpc; from: (table: string) => unknown };

beforeAll(async () => {
  const ua = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  webKeys = { p256dh: base64url.encode(new Uint8Array(await crypto.subtle.exportKey("raw", ua.publicKey))), auth: base64url.encode(new Uint8Array(16).fill(7)) };
});
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("BTY_PUSH_ENABLED", "true");
  vi.stubEnv("APNS_TEAM_ID", "TEAM123456"); vi.stubEnv("APNS_KEY_ID", "KEY1234567");
  vi.stubEnv("APNS_PRIVATE_KEY", "-----BEGIN PRIVATE KEY-----\nconfigurationfixture\n-----END PRIVATE KEY-----");
  const pub = new Uint8Array(65); pub[0] = 4;
  vi.stubEnv("VAPID_PUBLIC_KEY", base64url.encode(pub)); vi.stubEnv("VAPID_PRIVATE_KEY", base64url.encode(new Uint8Array(32).fill(2))); vi.stubEnv("VAPID_SUBJECT", "mailto:push@example.test");
  mocks.requireUser.mockResolvedValue({ user: { id: USER }, base: NextResponse.next() });
  mocks.rpc.mockImplementation(async (name, args) => ({ data: [{ result: name === "bty_register_push_subscription" ? "registered" : name === "bty_revoke_push_subscription" ? "revoked" : name === "bty_set_push_preferences" ? "updated" : "not_found", binding_id: BINDING }], error: null }));
  queries = []; preferences = null; device = null; dbError = null;
  admin = { rpc: mocks.rpc, from: table => {
    const query = { table, filters: [] as [string, unknown][] }; queries.push(query);
    const builder = {
      select: () => builder,
      eq: (key: string, value: unknown) => { query.filters.push([key,value]); return builder; },
      is: (key: string, value: unknown) => { query.filters.push([key,value]); return builder; },
      maybeSingle: async () => ({ data: table === "bty_push_preferences" ? preferences : device, error: dbError }),
    };
    return builder;
  } };
  mocks.getAdmin.mockReturnValue(admin);
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
const req = (path: string, method = "GET", body?: unknown, cookie = "") => new NextRequest(`https://arena.btydaily.com/api/bty/push/${path}`, { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) } });
const bindingCookie = `bty_push_binding=${INSTALL}:${BINDING}`;

describe("authenticated device installation binding", () => {
  it("derives ownership from the session and sets a Secure HttpOnly binding cookie after registration", async () => {
    const response = await register(req("devices", "POST", { installationId: INSTALL, transport: "apns", token, environment: "sandbox", locale: "ko", userId: "forged-owner" }));
    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith("bty_register_push_subscription", {
      p_actor_user_id: USER, p_installation_id: INSTALL, p_transport: "apns", p_apns_token: token,
      p_apns_environment: "sandbox", p_endpoint: null, p_p256dh: null, p_auth: null, p_locale: "ko", p_expected_binding_id: null,
    });
    const cookie = response.headers.get("set-cookie")!;
    expect(cookie).toContain("HttpOnly"); expect(cookie).toContain("Secure"); expect(cookie).toContain("SameSite=lax");
    expect(decodeURIComponent(cookie)).toContain(`${INSTALL}:${BINDING}`);
    expect(JSON.stringify(await response.json())).not.toContain(token);
  });
  it("supplies only this request's matching installation cookie as the compare-and-swap binding", async () => {
    await register(req("devices", "POST", { installationId: INSTALL, transport: "apns", token, environment: "production", locale: "en" }, bindingCookie));
    expect(mocks.rpc.mock.calls[0][1].p_expected_binding_id).toBe(BINDING);
  });
  it("returns a CAS conflict without overwriting or clearing the current cookie", async () => {
    mocks.rpc.mockResolvedValue({ data: [{ result: "conflict" }], error: null });
    const response = await register(req("devices", "POST", { installationId: INSTALL, transport: "apns", token, environment: "sandbox", locale: "en" }, bindingCookie));
    expect(response.status).toBe(409);
    expect(response.headers.get("set-cookie")).toBeNull();
  });
  it("distinguishes an unknown registration commit from a definitive input refusal", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "transport_unavailable" } });
    const response = await register(req("devices", "POST", { installationId: INSTALL, transport: "apns", token, environment: "sandbox", locale: "en" }));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ ok: false, code: "registration_unknown" });
    expect(response.headers.get("set-cookie")).toBeNull();
  });
  it("registers a validated Web Push endpoint and subscription keys", async () => {
    const response = await register(req("devices", "POST", { installationId: INSTALL, transport: "webpush", subscription: { endpoint: "https://fcm.googleapis.com/fcm/send/opaque", keys: webKeys }, locale: "en" }));
    expect(response.status).toBe(200);
    expect(mocks.rpc.mock.calls[0][1]).toMatchObject({ p_actor_user_id: USER, p_endpoint: "https://fcm.googleapis.com/fcm/send/opaque", p_p256dh: webKeys.p256dh, p_auth: webKeys.auth, p_apns_token: null });
  });
  it.each(["https://127.0.0.1/x", "https://fcm.googleapis.com.evil.test/x", "https://fcm.googleapis.com:444/x", "https://user:pass@fcm.googleapis.com/x"])("rejects untrusted endpoint%s before a database mutation", async endpoint => {
    const response = await register(req("devices", "POST", { installationId: INSTALL, transport: "webpush", subscription: { endpoint, keys: webKeys }, locale: "en" }));
    expect(response.status).toBe(400); expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("refuses malformed input, overlong bodies and unsupported native environments", async () => {
    for (const body of [{ installationId: "bad" }, { installationId: INSTALL, transport: "apns", token, environment: "https://evil.test", locale: "en" }, { installationId: INSTALL, transport: "apns", token, environment: "sandbox", locale: "en", padding: "x".repeat(9000) }]) expect((await register(req("devices", "POST", body))).status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("has no device write when the user is signed out or server setup is disabled", async () => {
    mocks.requireUser.mockResolvedValueOnce({ user: null, base: NextResponse.next() });
    expect((await register(req("devices", "POST", {}))).status).toBe(401);
    vi.stubEnv("BTY_PUSH_ENABLED", "false");
    expect((await register(req("devices", "POST", { installationId: INSTALL, transport: "apns", token, environment: "sandbox", locale: "en" }))).status).toBe(503);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("does not register or revoke through a cross-site request or a simple text/plain POST", async () => {
    const body = { installationId: INSTALL, transport: "apns", token, environment: "sandbox", locale: "en" };
    const crossSite = req("devices", "POST", body); crossSite.headers.set("origin", "https://evil.test");
    expect((await register(crossSite)).status).toBe(400);
    const plain = req("devices", "POST", body); plain.headers.set("content-type", "text/plain");
    expect((await register(plain)).status).toBe(400);
    const deletion = req("devices", "DELETE", undefined, bindingCookie); deletion.headers.set("origin", "https://evil.test");
    expect((await revoke(deletion)).status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("revokes only the session owner's cookie binding and clears it after durable success", async () => {
    const response = await revoke(req("devices", "DELETE", { userId: "forged-owner", bindingId: "forged-binding" }, bindingCookie));
    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith("bty_revoke_push_subscription", { p_actor_user_id: USER, p_installation_id: INSTALL, p_binding_id: BINDING });
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
  });
  it("treats logout double revocation and malformed cookies idempotently, but reports database failures", async () => {
    mocks.rpc.mockResolvedValue({ data: [{ result: "not_found" }], error: null });
    expect(await revokeCurrentPushBinding(req("devices", "DELETE", undefined, bindingCookie), USER, admin as never)).toBe(true);
    mocks.rpc.mockClear();
    expect(await revokeCurrentPushBinding(req("devices", "DELETE", undefined, "bty_push_binding=untrusted"), USER, admin as never)).toBe(true);
    expect(mocks.rpc).not.toHaveBeenCalled();
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "unavailable" } });
    const response = await revoke(req("devices", "DELETE", undefined, bindingCookie));
    expect(response.status).toBe(503); expect(response.headers.get("set-cookie")).toBeNull();
  });
});

describe("owned push preferences and notification navigation", () => {
  it("reads preferences and this exact active binding, defaulting to disabled when absent", async () => {
    let response = await settings(req("settings"));
    expect(await response.json()).toMatchObject({ ok: true, preferences: { enabled: false, saved: false, requests: false, replies: false }, currentDeviceRegistered: false });
    preferences = { enabled: true, saved: true, requests: false, replies: true }; device = { id: RESOURCE };
    response = await settings(req("settings", "GET", undefined, bindingCookie));
    expect(await response.json()).toMatchObject({ preferences, currentDeviceRegistered: true, configured: { native: true, web: true } });
    expect(queries.at(-1)?.filters).toEqual([["user_id", USER], ["installation_id", INSTALL], ["binding_id", BINDING], ["revoked_at", null]]);
    expect(response.headers.get("cache-control")).toContain("no-store");
  });
  it("stores only four validated preference booleans for the verified account", async () => {
    const body = { enabled: true, saved: false, requests: true, replies: false };
    expect((await setPreferences(req("settings", "PUT", body))).status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith("bty_set_push_preferences", { p_actor_user_id: USER, p_enabled: true, p_saved: false, p_requests: true, p_replies: false });
    expect((await setPreferences(req("settings", "PUT", { ...body, userId: "forged" }))).status).toBe(400);
    expect((await setPreferences(req("settings", "PUT", { ...body, saved: "true" }))).status).toBe(400);
  });
  it("returns only an owned, closed-vocabulary notification destination", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: [{ result: "found", kind: "track_reply", announcement_id: RESOURCE, role: "host", locale: "ko" }], error: null });
    const response = await notification(req(`notifications/${EVENT}`), { params: Promise.resolve({ id: EVENT }) });
    expect(await response.json()).toEqual({ ok: true, destination: { kind: "announcement", announcementId: RESOURCE, role: "host" }, locale: "ko" });
    expect(mocks.rpc).toHaveBeenCalledWith("bty_get_push_notification", { p_actor_user_id: USER, p_event_id: EVENT });
    expect(mocks.rpc.mock.calls.every(call => !/evidence|respond|acknowledge/.test(call[0]))).toBe(true);
  });
  it("refuses foreign notifications, crafted paths and arbitrary returned URLs equally", async () => {
    expect((await notification(req(`notifications/${EVENT}`), { params: Promise.resolve({ id: EVENT }) })).status).toBe(404);
    mocks.rpc.mockResolvedValueOnce({ data: [{ result: "found", kind: "track_reply", announcement_id: "https://evil.test/", role: "host" }], error: null });
    expect((await notification(req(`notifications/${EVENT}`), { params: Promise.resolve({ id: EVENT }) })).status).toBe(404);
    mocks.rpc.mockClear();
    expect((await notification(req("notifications/bad"), { params: Promise.resolve({ id: "bad" }) })).status).toBe(404);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("returns only non-secret public configuration", async () => {
    const response = await configuration(); const json = await response.json();
    expect(Object.keys(json).sort()).toEqual(["enabled", "nativeConfigured", "ok", "webConfigured", "webVapidPublicKey"]);
    expect(JSON.stringify(json)).not.toContain("PRIVATE KEY");
    expect(JSON.stringify(json)).not.toContain(process.env.VAPID_PRIVATE_KEY);
  });
});
