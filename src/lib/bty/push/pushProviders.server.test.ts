import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { base64url, decodeJwt, decodeProtectedHeader, exportJWK, exportPKCS8, generateKeyPair, jwtVerify } from "jose";
import { preparePushTransport } from "./pushProviders.server";
import { getPushConfiguration, safeWebPushEndpoint, validApnsToken, type PushEnv } from "./pushConfig.server";
import { buildPrivatePushPayload } from "./pushPayload";
import type { PushDeliveryClaim } from "@/domain/push/pushTypes";

const EVENT = "aaaaaaaa-0000-4000-8000-000000000001";
const claim: PushDeliveryClaim = {
  delivery_id: "aaaaaaaa-0000-4000-8000-000000000002", event_id: EVENT,
  subscription_id: "aaaaaaaa-0000-4000-8000-000000000003", binding_id: "aaaaaaaa-0000-4000-8000-000000000004", claim_token: "aaaaaaaa-0000-4000-8000-000000000005",
  transport: "apns", kind: "track_request", locale: "en", expires_at: "2030-12-15T22:00:00Z",
  apns_token: "ab".repeat(32), apns_environment: "sandbox", endpoint: null, p256dh: null, auth: null,
};
let env: PushEnv;
let apnsPublic: Awaited<ReturnType<typeof generateKeyPair>>["publicKey"];
let webClaim: PushDeliveryClaim;

beforeAll(async () => {
  const apns = await generateKeyPair("ES256", { extractable: true });
  apnsPublic = apns.publicKey;
  const vapid = await generateKeyPair("ES256", { extractable: true });
  const v = await exportJWK(vapid.privateKey);
  const pub = new Uint8Array([4, ...base64url.decode(v.x!), ...base64url.decode(v.y!)]);
  env = { BTY_PUSH_ENABLED: "true", APNS_TEAM_ID: "ABCDE12345", APNS_KEY_ID: "KEY1234567", APNS_PRIVATE_KEY: await exportPKCS8(apns.privateKey), VAPID_PUBLIC_KEY: base64url.encode(pub), VAPID_PRIVATE_KEY: v.d!, VAPID_SUBJECT: "mailto:push@example.test" };
  const ua = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const uaPublic = await crypto.subtle.exportKey("raw", ua.publicKey);
  webClaim = { ...claim, transport: "webpush", apns_token: null, apns_environment: null, endpoint: "https://web.push.apple.com/endpoint/token", p256dh: base64url.encode(new Uint8Array(uaPublic)), auth: base64url.encode(new Uint8Array(16).fill(1)) };
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("privacy and provider configuration", () => {
  it("defaults off even with valid keys and exposes only the public VAPID key", () => {
    expect(getPushConfiguration({ ...env, BTY_PUSH_ENABLED: undefined })).toEqual({ enabled: false, nativeConfigured: false, apnsConfigured: false, webConfigured: false, webVapidPublicKey: null });
    const config = getPushConfiguration(env);
    expect(config.nativeConfigured).toBe(true);
    expect(config.webVapidPublicKey).toBe(env.VAPID_PUBLIC_KEY);
    expect(JSON.stringify(config)).not.toContain(env.VAPID_PRIVATE_KEY);
    expect(JSON.stringify(config)).not.toContain("PRIVATE KEY");
  });
  it.each(["saved_reminder", "track_request", "track_response", "track_reply"] as const)("%s contains generic copy and exactly two opaque navigation fields", kind => {
    const payload = buildPrivatePushPayload(EVENT, kind, "en");
    expect(payload.title).toBe("BTY");
    expect(Object.keys(payload.data).sort()).toEqual(["locale", "notificationId"]);
    expect(payload.data).toEqual({ notificationId: EVENT, locale: "en" });
    expect(JSON.stringify(payload)).not.toMatch(/https:|userId|captureId|announcementId|source|responseText/);
  });
  it("refuses malformed opaque identifiers and APNs device tokens", () => {
    expect(() => buildPrivatePushPayload("../../user", "track_request", "en")).toThrow("invalid_push_payload");
    expect(() => buildPrivatePushPayload(EVENT, "toString" as never, "en")).toThrow("invalid_push_payload");
    expect(() => buildPrivatePushPayload(EVENT, "track_request", "__proto__" as never)).toThrow("invalid_push_payload");
    for (const bad of ["ab".repeat(15), "ab".repeat(257), "x".repeat(64), "ab".repeat(31) + "a", ` ${claim.apns_token}`]) expect(validApnsToken(bad)).toBe(false);
  });
  it.each(["https://127.0.0.1/x", "https://fcm.googleapis.com.evil.test/x", "http://fcm.googleapis.com/x", "https://fcm.googleapis.com:444/x", "https://user:pass@fcm.googleapis.com/x", "https://fcm.googleapis.com/x#token", "https://push.apple.com/x", "https://updates.push.services.mozilla.com.evil.test/x", "https://[::1]/x"])("refuses non-provider endpoint %s", endpoint => expect(safeWebPushEndpoint(endpoint)).toBeNull());
  it.each(["https://web.push.apple.com/x", "https://fcm.googleapis.com/fcm/send/x", "https://updates.push.services.mozilla.com/wpush/v2/x"])("accepts exact trusted push origins %s", endpoint => expect(safeWebPushEndpoint(endpoint)).toBe(endpoint));
});

describe("APNs provider requests", () => {
  it("signs a verifiable ES256 token and submits only a private generic alert", async () => {
    const send = vi.fn<typeof fetch>(async () => new Response(null, { status: 200 }));
    const provider = await preparePushTransport("apns", env, send);
    expect(await provider!.send(claim)).toEqual({ outcome: "accepted" });
    const [url, init] = send.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://api.sandbox.push.apple.com/3/device/${claim.apns_token}`);
    expect(init.redirect).toBe("error");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const headers = init.headers as Record<string, string>;
    expect(headers["apns-topic"]).toBe("com.btyarena.app");
    expect(headers["apns-push-type"]).toBe("alert");
    const token = headers.authorization.slice("bearer ".length);
    expect(decodeProtectedHeader(token)).toMatchObject({ alg: "ES256", kid: "KEY1234567" });
    expect((await jwtVerify(token, apnsPublic, { issuer: "ABCDE12345" })).payload.iat).toBeTypeOf("number");
    const body = JSON.parse(String(init.body));
    expect(Object.keys(body).sort()).toEqual(["aps", "locale", "notificationId"]);
    expect(body.aps.alert).toEqual({ title: "BTY", body: "You have a new request in BTY." });
    expect(body.notificationId).toBe(EVENT);
  });
  it("uses the production host only for the production enum", async () => {
    const send = vi.fn<typeof fetch>(async () => new Response(null, { status: 200 }));
    const provider = await preparePushTransport("apns", env, send);
    await provider!.send({ ...claim, apns_environment: "production" });
    expect(send.mock.calls[0][0]).toContain("https://api.push.apple.com/");
    expect(await provider!.send({ ...claim, apns_environment: "https://evil.test" as never })).toEqual({ outcome: "invalid_subscription" });
    expect(send).toHaveBeenCalledOnce();
  });
  it("reuses authorization for45minutes and refreshes afterward without per-message token churn", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-01-01T00:00:00Z"));
    const send = vi.fn<typeof fetch>(async () => new Response(null, { status: 200 }));
    await (await preparePushTransport("apns", env, send))!.send(claim);
    vi.setSystemTime(new Date("2027-01-01T00:20:00Z"));
    await (await preparePushTransport("apns", env, send))!.send(claim);
    vi.setSystemTime(new Date("2027-01-01T00:46:00Z"));
    await (await preparePushTransport("apns", env, send))!.send(claim);
    const tokens = send.mock.calls.map(call => ((call as unknown as [string, RequestInit])[1].headers as Record<string, string>).authorization);
    expect(tokens[0]).toBe(tokens[1]);
    expect(tokens[2]).not.toBe(tokens[0]);
  });
  it.each([[410, {}, "invalid_subscription"], [400, { reason: "BadDeviceToken" }, "invalid_subscription"], [400, { reason: "BadPayload" }, "permanent"], [429, {}, "retry"], [503, {}, "retry"], [403, {}, "retry"]] as const)("maps definitive status%s without a second send", async (status, body, outcome) => {
    const send = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status, headers: { "retry-after": "999999" } }));
    const result = await (await preparePushTransport("apns", env, send))!.send(claim);
    expect(result.outcome).toBe(outcome);
    if (result.outcome === "retry") expect(result.retryAfterSeconds).toBeLessThanOrEqual(3600);
    expect(send).toHaveBeenCalledOnce();
  });
  it("treats a lost response and timeout as unknown, never as permission to retry", async () => {
    const lost = vi.fn(async () => { throw new Error("token_and_device_must_not_be_logged"); });
    expect(await (await preparePushTransport("apns", env, lost))!.send(claim)).toEqual({ outcome: "unknown" });
    expect(lost).toHaveBeenCalledOnce();
    vi.useFakeTimers();
    const hanging = vi.fn((_url: unknown, init?: RequestInit) => new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted")))));
    const sender = await preparePushTransport("apns", env, hanging);
    const result = sender!.send(claim);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await result).toEqual({ outcome: "unknown" });
    expect(hanging).toHaveBeenCalledOnce();
  });
  it("does not dispatch with expired data or broken credentials", async () => {
    const send = vi.fn();
    expect(await preparePushTransport("apns", { ...env, APNS_PRIVATE_KEY: "-----BEGIN PRIVATE KEY-----\ninvalid\n-----END PRIVATE KEY-----" }, send)).toBeNull();
    expect(await (await preparePushTransport("apns", env, send))!.send({ ...claim, expires_at: "2000-01-01" })).toEqual({ outcome: "permanent" });
    expect(send).not.toHaveBeenCalled();
  });
});

describe("standard encrypted Web Push provider request", () => {
  it("refuses a VAPID public/private mismatch during credential preflight", async () => {
    const other = await generateKeyPair("ES256", { extractable: true });
    const secret = (await exportJWK(other.privateKey)).d;
    const send = vi.fn();
    expect(await preparePushTransport("webpush", { ...env, VAPID_PRIVATE_KEY: secret }, send)).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });
  it("uses VAPID origin audience and encrypts the two-field app resolver payload", async () => {
    const send = vi.fn<typeof fetch>(async () => new Response(null, { status: 201 }));
    const result = await (await preparePushTransport("webpush", env, send))!.send(webClaim);
    expect(result).toEqual({ outcome: "accepted" });
    const [url, init] = send.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(webClaim.endpoint);
    expect(init.redirect).toBe("error");
    const headers = init.headers as Record<string, string>;
    expect(headers["content-encoding"]).toBe("aes128gcm");
    const token = /^vapid t=([^,]+), k=/.exec(headers.authorization)![1];
    const decoded = decodeJwt(token);
    expect(decoded.aud).toBe("https://web.push.apple.com");
    expect(decoded.sub).toBe("mailto:push@example.test");
    expect(decoded.exp! - decoded.iat!).toBe(12 * 3600);
    const p = base64url.decode(env.VAPID_PUBLIC_KEY!);
    const key = await import("jose").then(j => j.importJWK({ kty: "EC", crv: "P-256", x: base64url.encode(p.slice(1,33)), y: base64url.encode(p.slice(33)) }, "ES256"));
    await expect(jwtVerify(token, key)).resolves.toBeTruthy();
    expect(init.body).toBeInstanceOf(Uint8Array);
    expect(new TextDecoder().decode(init.body as Uint8Array)).not.toContain(EVENT);
  });
  it("checks endpoints and keys again at send time before handing credentials to a network", async () => {
    const send = vi.fn();
    const provider = await preparePushTransport("webpush", env, send);
    expect(await provider!.send({ ...webClaim, endpoint: "https://evil.test/token" })).toEqual({ outcome: "invalid_subscription" });
    expect(await provider!.send({ ...webClaim, auth: "invalid" })).toEqual({ outcome: "invalid_subscription" });
    expect(send).not.toHaveBeenCalled();
  });
});
