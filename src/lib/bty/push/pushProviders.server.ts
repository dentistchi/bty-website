import { importJWK, importPKCS8, SignJWT, base64url, compactVerify } from "jose";
import type { PushDeliveryClaim, PushSendResult, PushTransport } from "@/domain/push/pushTypes";
import { APNS_TOPIC, decodePushKey, getPushConfiguration, safeWebPushEndpoint, validApnsToken, type PushEnv } from "./pushConfig.server";
import { buildPrivatePushPayload } from "./pushPayload";
import { encryptWebPushPayload, validateWebPushKeys } from "./webPushEncryption.server";

type PreparedSender = { send: (claim: PushDeliveryClaim) => Promise<PushSendResult> };
let apnsCache: { team: string; kid: string; pem: string; issuedAt: number; token: string } | null = null;

async function apnsAuthorization(env: PushEnv): Promise<string> {
  const team = env.APNS_TEAM_ID!, kid = env.APNS_KEY_ID!, pem = env.APNS_PRIVATE_KEY!.replace(/\\n/g, "\n");
  const now = Math.floor(Date.now() / 1000);
  if (apnsCache && apnsCache.team === team && apnsCache.kid === kid && apnsCache.pem === pem && now >= apnsCache.issuedAt && now - apnsCache.issuedAt < 45 * 60) return apnsCache.token;
  const key = await importPKCS8(pem, "ES256");
  const token = await new SignJWT({}).setProtectedHeader({ alg: "ES256", kid }).setIssuer(team).setIssuedAt(now).sign(key);
  apnsCache = { team, kid, pem, issuedAt: now, token };
  return token;
}

function retryAfter(response: { headers: Headers }): number {
  const value = response.headers.get("retry-after");
  const seconds = value && /^\d+$/.test(value) ? Number(value) : value ? (Date.parse(value) - Date.now()) / 1000 : 60;
  return Number.isFinite(seconds) ? Math.max(30, Math.min(3600, Math.ceil(seconds))) : 60;
}

/** One dispatch attempt. A timeout or a connection loss after dispatch is never retried automatically. */
type ProviderReply = { status: number; headers: Headers; reason: string };
async function post(url: string, init: RequestInit, fetchImpl: typeof fetch, readApnsReason = false): Promise<ProviderReply | null> {
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<null>(resolve => { timeout = setTimeout(() => { controller.abort(); resolve(null); }, 10_000); });
  const attempt = async (): Promise<ProviderReply | null> => {
    const response = await fetchImpl(url, { ...init, redirect: "error", signal: controller.signal });
    let reason = "";
    if (readApnsReason && response.status === 400 && response.body) {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let body = "", bytes = 0;
      try {
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          bytes += chunk.value.byteLength;
          if (bytes > 4096) { await reader.cancel(); break; }
          body += decoder.decode(chunk.value, { stream: true });
        }
        if (bytes <= 4096) reason = String((JSON.parse(body) as { reason?: unknown }).reason ?? "");
      } catch { /* The status still proves a rejection; never log provider bodies. */ }
      finally { reader.releaseLock(); }
    }
    return { status: response.status, headers: response.headers, reason };
  };
  try { return await Promise.race([attempt(), expired]); }
  catch { return null; }
  finally { if (timeout !== undefined) clearTimeout(timeout); }
}

/** Credentials are imported before the durable send boundary. Missing/broken configuration sends nothing. */
export async function preparePushTransport(transport: PushTransport, env: PushEnv, fetchImpl: typeof fetch = fetch): Promise<PreparedSender | null> {
  const config = getPushConfiguration(env);
  if (transport === "apns") {
    if (!config.nativeConfigured) return null;
    let token: string;
    try { token = await apnsAuthorization(env); } catch { return null; }
    return { send: async claim => {
      if (!validApnsToken(claim.apns_token) || !["sandbox", "production"].includes(claim.apns_environment ?? "")) return { outcome: "invalid_subscription" };
      const expiresAt = Math.floor(Date.parse(claim.expires_at) / 1000);
      if (!Number.isFinite(expiresAt) || expiresAt <= Math.floor(Date.now() / 1000)) return { outcome: "permanent" };
      let payload: ReturnType<typeof buildPrivatePushPayload>;
      try { payload = buildPrivatePushPayload(claim.event_id, claim.kind, claim.locale); } catch { return { outcome: "permanent" }; }
      const host = claim.apns_environment === "sandbox" ? "api.sandbox.push.apple.com" : "api.push.apple.com";
      const response = await post(`https://${host}/3/device/${claim.apns_token}`, {
        method: "POST",
        headers: { authorization: `bearer ${token}`, "apns-topic": APNS_TOPIC, "apns-push-type": "alert", "apns-priority": "10", "apns-expiration": String(expiresAt), "content-type": "application/json" },
        body: JSON.stringify({ aps: { alert: { title: payload.title, body: payload.body }, sound: "default" }, ...payload.data }),
      }, fetchImpl, true);
      if (!response) return { outcome: "unknown" };
      if (response.status === 200) return { outcome: "accepted" };
      if (response.status === 410) return { outcome: "invalid_subscription" };
      if (response.status === 429 || response.status >= 500) return { outcome: "retry", retryAfterSeconds: retryAfter(response) };
      if (response.status === 403) return { outcome: "retry", retryAfterSeconds: 300 };
      return { outcome: ["BadDeviceToken", "DeviceTokenNotForTopic", "Unregistered"].includes(response.reason) ? "invalid_subscription" : "permanent" };
    } };
  }
  if (!config.webConfigured) return null;
  const publicBytes = decodePushKey(env.VAPID_PUBLIC_KEY, 65)!;
  let key: Awaited<ReturnType<typeof importJWK>>;
  try {
    key = await importJWK({ kty: "EC", crv: "P-256", x: base64url.encode(publicBytes.slice(1, 33)), y: base64url.encode(publicBytes.slice(33)), d: env.VAPID_PRIVATE_KEY }, "ES256");
    // Reject malformed credentials before marking any delivery as sending.
    const proof = await new SignJWT({}).setProtectedHeader({ alg: "ES256" }).sign(key);
    const publicKey = await importJWK({ kty: "EC", crv: "P-256", x: base64url.encode(publicBytes.slice(1, 33)), y: base64url.encode(publicBytes.slice(33)) }, "ES256");
    await compactVerify(proof, publicKey, { algorithms: ["ES256"] });
  } catch { return null; }
  return { send: async claim => {
    const endpoint = safeWebPushEndpoint(claim.endpoint);
    if (!endpoint || !validateWebPushKeys(claim.p256dh ?? "", claim.auth ?? "")) return { outcome: "invalid_subscription" };
    const ttl = Math.floor((Date.parse(claim.expires_at) - Date.now()) / 1000);
    if (!Number.isFinite(ttl) || ttl <= 0) return { outcome: "permanent" };
    let authorization: string, encrypted: Uint8Array;
    try {
      const payload = buildPrivatePushPayload(claim.event_id, claim.kind, claim.locale);
      encrypted = await encryptWebPushPayload({ payload: new TextEncoder().encode(JSON.stringify(payload.data)), p256dh: claim.p256dh!, auth: claim.auth! });
      const now = Math.floor(Date.now() / 1000);
      authorization = await new SignJWT({}).setProtectedHeader({ alg: "ES256", typ: "JWT" }).setAudience(new URL(endpoint).origin).setSubject(env.VAPID_SUBJECT!.trim()).setIssuedAt(now).setExpirationTime(now + 12 * 3600).sign(key);
    } catch { return { outcome: "permanent" }; }
    const response = await post(endpoint, {
      method: "POST", body: encrypted as unknown as BodyInit,
      headers: { authorization: `vapid t=${authorization}, k=${env.VAPID_PUBLIC_KEY}`, TTL: String(Math.min(ttl, 24 * 3600)), "content-type": "application/octet-stream", "content-encoding": "aes128gcm", urgency: "normal" },
    }, fetchImpl);
    if (!response) return { outcome: "unknown" };
    if (response.status >= 200 && response.status < 300) return { outcome: "accepted" };
    if (response.status === 404 || response.status === 410) return { outcome: "invalid_subscription" };
    if (response.status === 429 || response.status >= 500) return { outcome: "retry", retryAfterSeconds: retryAfter(response) };
    if (response.status === 401 || response.status === 403) return { outcome: "retry", retryAfterSeconds: 300 };
    return { outcome: "permanent" };
  } };
}
