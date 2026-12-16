import { base64url } from "jose";

export type PushEnv = {
  [name: string]: string | undefined;
  BTY_PUSH_ENABLED?: string;
  APNS_TEAM_ID?: string;
  APNS_KEY_ID?: string;
  APNS_PRIVATE_KEY?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
};

export const APNS_TOPIC = "com.btyarena.app";
export const PUSH_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isPushUuid = (raw: unknown): raw is string => typeof raw === "string" && PUSH_UUID.test(raw);

export function decodePushKey(raw: unknown, bytes: number): Uint8Array | null {
  if (typeof raw !== "string" || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  try {
    const decoded = base64url.decode(raw);
    return decoded.length === bytes && base64url.encode(decoded) === raw ? decoded : null;
  } catch { return null; }
}

export function safeWebPushEndpoint(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 4096 || raw.trim() !== raw) return null;
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase();
    const allowed = host.endsWith(".push.apple.com") || host === "fcm.googleapis.com" || host === "updates.push.services.mozilla.com";
    return url.protocol === "https:" && allowed && !url.port && !url.username && !url.password && !url.hash ? url.toString() : null;
  } catch { return null; }
}

export function validApnsToken(raw: unknown): raw is string {
  return typeof raw === "string" && /^[0-9a-f]{32,512}$/i.test(raw) && raw.length % 2 === 0;
}

export function getPushConfiguration(env: PushEnv = process.env) {
  const enabled = env.BTY_PUSH_ENABLED === "true";
  const apnsConfigured = enabled && /^[A-Za-z0-9]{10}$/.test(env.APNS_TEAM_ID ?? "") && /^[A-Za-z0-9]{10}$/.test(env.APNS_KEY_ID ?? "") && Boolean(env.APNS_PRIVATE_KEY?.includes("-----BEGIN PRIVATE KEY-----"));
  const publicKey = decodePushKey(env.VAPID_PUBLIC_KEY, 65);
  const privateKey = decodePushKey(env.VAPID_PRIVATE_KEY, 32);
  const subject = env.VAPID_SUBJECT?.trim() ?? "";
  let validSubject = false;
  try {
    const uri = new URL(subject);
    validSubject = uri.protocol === "mailto:" ? Boolean(uri.pathname) : uri.protocol === "https:" && !uri.username && !uri.password;
  } catch { /* No contact URI means no provider request. */ }
  const webConfigured = enabled && publicKey?.[0] === 4 && Boolean(privateKey) && validSubject;
  return {
    enabled, nativeConfigured: apnsConfigured, apnsConfigured, webConfigured,
    webVapidPublicKey: webConfigured ? env.VAPID_PUBLIC_KEY! : null,
  };
}
