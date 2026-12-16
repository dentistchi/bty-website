import { isNative } from "./isNative";
import { isTeamsTabPath } from "@/domain/teams/tabRuntime";
import type { PushDestination, PushLocale } from "@/domain/push/pushTypes";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const PUSH_CLIENT_CHANGED = "bty:push-client-changed";
export const PUSH_SESSION_CLEARED = "bty:push-session-cleared";
export type PushTap = { notificationId: string; locale: PushLocale };
type Handle = { remove: () => unknown };
type NativePush = {
  checkPermissions(): Promise<{ receive: string }>;
  requestPermissions(): Promise<{ receive: string }>;
  register(): Promise<void>;
  unregister(): Promise<void>;
  addListener(name: string, cb: (value: any) => void): Promise<Handle> | Handle;
};
type PushInfo = { getInfo(): Promise<{ installationId: string; environment: "sandbox" | "production" }> };
let account: string | null = null;
let epoch = 0;
let writes: Promise<unknown> = Promise.resolve();
let nativeOperations: Promise<unknown> = Promise.resolve();
let registrationUncertain = false;
function bounded<T>(promise: Promise<T>, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), 15000); })]).finally(() => clearTimeout(timer));
}

function nativePlugins(): { push: NativePush; info: PushInfo } | null {
  if (typeof window === "undefined" || !isNative()) return null;
  if (window.Capacitor?.isNativePlatform?.() !== true || window.Capacitor.getPlatform?.() !== "ios") return null;
  const plugins = window.Capacitor.Plugins as unknown as { PushNotifications?: NativePush; BTYPushInfo?: PushInfo };
  return plugins?.PushNotifications && plugins?.BTYPushInfo ? { push: plugins.PushNotifications, info: plugins.BTYPushInfo } : null;
}
export function pushRuntime(): "native" | "web" | "install" | "unsupported" | "teams" {
  if (typeof window === "undefined") return "unsupported";
  if (isTeamsTabPath(window.location.pathname) || window.self !== window.top) return "teams";
  if (isNative()) return nativePlugins() ? "native" : "unsupported";
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia?.("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  if (ios && !standalone) return "install";
  return window.isSecureContext && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window ? "web" : "unsupported";
}
export function parsePushTap(value: unknown): PushTap | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.notificationId !== "string" || !UUID.test(v.notificationId)) return null;
  return { notificationId: v.notificationId.toLowerCase(), locale: v.locale === "ko" ? "ko" : "en" };
}
/** Only a server-owned destination enum, never a returned URL. */
export function pushDestinationPath(destination: PushDestination, locale: PushLocale): string | null {
  if (!destination || typeof destination !== "object") return null;
  const query = new URLSearchParams({ tab: "today" });
  if (destination.kind === "saved" && UUID.test(destination.captureId ?? "")) {
    query.set("view", "saved"); query.set("capture", destination.captureId.toLowerCase());
  } else if (destination.kind === "announcement" && UUID.test(destination.announcementId ?? "") && (destination.role === "host" || destination.role === "recipient")) {
    query.set("announcement", destination.announcementId.toLowerCase()); query.set("announcementRole", destination.role);
  } else return null;
  return `/${locale === "ko" ? "ko" : "en"}/app?${query}`;
}
function installationId(): string {
  const key = "bty.push.installation.v1";
  const stored = localStorage.getItem(key);
  if (stored && UUID.test(stored)) return stored;
  const id = crypto.randomUUID();
  localStorage.setItem(key, id);
  return id;
}
async function persist(body: unknown, expected: number): Promise<void> {
  const run = writes.catch(() => undefined).then(async () => {
    if (!account || expected !== epoch) throw new Error("account_changed");
    let res: Response;
    try {
      // Keep the actual request alive even if the UI wait expires. Its Set-Cookie must settle
      // before logout can revoke a newly created binding; aborting would lose that authority.
      res = await fetch("/api/bty/push/devices", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    } catch { registrationUncertain = true; throw new Error("registration_uncertain"); }
    const data = await res.json().catch(() => null);
    registrationUncertain = data?.code === "registration_unknown"
      || res.status >= 500 && data?.code !== "push_not_configured"
      || res.ok && data?.ok !== true;
    if (registrationUncertain) throw new Error("registration_uncertain");
    if (!res.ok || data?.ok !== true || expected !== epoch) throw new Error("registration_failed");
    window.dispatchEvent(new Event(PUSH_CLIENT_CHANGED));
  });
  writes = run;
  return bounded(run, "registration_timeout");
}
async function performNativeRegistration(locale: PushLocale, expected: number): Promise<void> {
  const bridge = nativePlugins();
  if (!bridge) throw new Error("native_unavailable");
  const info = await bridge.info.getInfo();
  if (!UUID.test(info.installationId) || !["sandbox", "production"].includes(info.environment)) throw new Error("native_info_unavailable");
  let handles: Handle[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const token = await new Promise<string>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("registration_timeout")), 15000);
      void (async () => {
        handles.push(await bridge.push.addListener("registration", value => {
          if (typeof value?.value === "string" && /^[0-9a-f]{32,512}$/i.test(value.value)) resolve(value.value);
          else reject(new Error("invalid_token"));
        }));
        handles.push(await bridge.push.addListener("registrationError", () => reject(new Error("registration_failed"))));
        await bridge.push.register();
      })().catch(() => reject(new Error("registration_failed")));
    });
    await persist({ installationId: info.installationId, transport: "apns", token, environment: info.environment, locale }, expected);
  } finally {
    clearTimeout(timer);
    for (const handle of handles) void handle.remove();
    handles = [];
  }
}
function registerNative(locale: PushLocale, expected: number): Promise<void> {
  const run = nativeOperations.catch(() => undefined).then(async () => {
    if (expected !== epoch || !account) throw new Error("account_changed");
    await performNativeRegistration(locale, expected);
  });
  nativeOperations = run;
  return run;
}
function keyBytes(value: string): Uint8Array<ArrayBuffer> {
  const base = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base.padEnd(Math.ceil(base.length / 4) * 4, "="));
  return Uint8Array.from(binary, c => c.charCodeAt(0));
}
let pausedInDocument = false;
function devicePaused(): boolean { try { return pausedInDocument || localStorage.getItem("bty.push.paused.v1") === "1"; } catch { return pausedInDocument; } }
function setDevicePaused(value: boolean): void {
  pausedInDocument = value;
  try { if (value) localStorage.setItem("bty.push.paused.v1", "1"); else localStorage.removeItem("bty.push.paused.v1"); } catch {}
}
export async function disconnectLocalPushDevice(): Promise<void> {
  setDevicePaused(true);
  await resetPushClientForLogout(true);
}
function hasVapidKey(subscription: PushSubscription, wanted: Uint8Array): boolean {
  const current = subscription.options?.applicationServerKey;
  if (!current) return false;
  const bytes = new Uint8Array(current);
  return bytes.length === wanted.length && bytes.every((byte, index) => byte === wanted[index]);
}
async function postWebSubscription(subscription: PushSubscription, locale: PushLocale, expected: number): Promise<void> {
  const json = subscription.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) throw new Error("subscription_failed");
  await persist({ installationId: installationId(), transport: "webpush", subscription: { endpoint: json.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth } }, locale }, expected);
}
export async function enablePushNotifications(input: { locale: PushLocale; webVapidPublicKey: string | null }): Promise<void> {
  const runtime = pushRuntime();
  const expected = epoch;
  const actor = account;
  if (!actor) throw new Error("sign_in_required");
  const stillCurrent = () => { if (expected !== epoch || account !== actor) throw new Error("account_changed"); };
  if (runtime === "native") {
    // Invoked directly by the person's button; registering never silently prompts.
    const bridge = nativePlugins()!;
    const permission = await bridge.push.requestPermissions();
    if (permission.receive !== "granted") throw new Error("permission_denied");
    stillCurrent();
    await registerNative(input.locale, expected);
    setDevicePaused(false);
    return;
  }
  if (runtime !== "web" || !input.webVapidPublicKey) throw new Error("push_unavailable");
  // Call before any fetch/await: iOS requires the permission prompt to belong to this gesture.
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("permission_denied");
  stillCurrent();
  await bounded(navigator.serviceWorker.register("/bty-push-sw.js", { scope: "/" }), "service_worker_timeout");
  // Registration may still be installing; subscribe only once an active worker exists.
  const registration = await bounded(navigator.serviceWorker.ready, "service_worker_timeout");
  const configuredKey = keyBytes(input.webVapidPublicKey);
  let subscription = await registration.pushManager.getSubscription();
  stillCurrent();
  if (subscription && !hasVapidKey(subscription, configuredKey)) {
    if (!await subscription.unsubscribe()) throw new Error("subscription_failed");
    stillCurrent();
    subscription = null;
  }
  if (!subscription) subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: configuredKey });
  stillCurrent();
  await postWebSubscription(subscription, input.locale, expected);
  setDevicePaused(false);
}
/** Rebind an already-authorized device after account/session restoration; no permission prompt. */
export async function syncPushAccount(userId: string | null, locale: PushLocale): Promise<void> {
  account = userId; const expected = ++epoch;
  if (!userId || devicePaused()) return;
  try {
    const runtime = pushRuntime();
    if (runtime === "native" && (await nativePlugins()!.push.checkPermissions()).receive === "granted") {
      await registerNative(locale, expected);
    } else if (runtime === "web" && Notification.permission === "granted") {
      const registration = await navigator.serviceWorker.getRegistration("/");
      const subscription = await registration?.pushManager.getSubscription();
      if (subscription) await postWebSubscription(subscription, locale, expected);
    }
  } catch { /* Settings exposes the server's actual registration state. Never claim success. */ }
}
/** Stop local delivery/intents immediately; server logout also revokes its current binding. */
export async function resetPushClientForLogout(keepAccount = false): Promise<void> {
  if (!keepAccount) account = null;
  epoch++;
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(PUSH_SESSION_CLEARED));
  try {
    if (pushRuntime() === "native") {
      const run = nativeOperations.catch(() => undefined).then(() => nativePlugins()?.push.unregister());
      nativeOperations = run;
      await run;
    }
    if (pushRuntime() === "web") {
      const registration = await navigator.serviceWorker.getRegistration("/");
      await (await registration?.pushManager.getSubscription())?.unsubscribe();
    }
  } catch { /* Server revocation is authoritative; sign-out still proceeds. */ }
}
/** Listener installation has no permission/registration side effect. */
export function installPushTapListeners(onTap: (tap: PushTap) => void): () => void {
  let disposed = false;
  let handle: Handle | undefined;
  const bridge = nativePlugins();
  if (bridge) {
    void Promise.resolve(bridge.push.addListener("pushNotificationActionPerformed", event => {
      const tap = parsePushTap(event?.notification?.data);
      if (!disposed && tap) onTap(tap);
    })).then(h => { if (disposed) void h.remove(); else handle = h; }).catch(() => {});
  }
  const message = (event: MessageEvent) => {
    if (event.data?.type !== "BTY_PUSH_OPEN") return;
    const tap = parsePushTap(event.data);
    if (tap) onTap(tap);
  };
  if (!bridge && pushRuntime() === "web") navigator.serviceWorker.addEventListener("message", message);
  return () => { disposed = true; void handle?.remove(); navigator.serviceWorker?.removeEventListener("message", message); };
}

/** Stop in-flight rebinds, revoke this cookie-bound installation while auth still exists. */
export async function revokePushBeforeLogout(): Promise<void> {
  const hadAccount = account !== null;
  epoch++;
  await bounded(writes.catch(() => undefined), "push_subscription");
  if (registrationUncertain) throw new Error("push_subscription");
  if (hadAccount) {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 15000);
    try {
      const res = await fetch("/api/bty/push/devices", { method: "DELETE", credentials: "include", signal: abort.signal });
      if (!res.ok || (await res.json().catch(() => null))?.ok !== true) throw new Error("push_subscription");
    } finally { clearTimeout(timer); }
  }
  // Auth is still present until the caller's central logout succeeds. Keep that account available
  // for an explicit reconnect if central logout fails; no automatic rebind is triggered here.
  await resetPushClientForLogout(true);
}
