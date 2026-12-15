/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const H = vi.hoisted(() => ({ native: false }));
vi.mock("./isNative", () => ({ isNative: () => H.native }));
import { disconnectLocalPushDevice, enablePushNotifications, installPushTapListeners, parsePushTap, pushDestinationPath, pushRuntime, revokePushBeforeLogout, syncPushAccount } from "./pushNotifications";
const ID = "12345678-1234-4123-8123-123456789abc";
let subscription: { options: { applicationServerKey: ArrayBuffer }; toJSON: () => object; unsubscribe: ReturnType<typeof vi.fn> };
let registration: { pushManager: { getSubscription: ReturnType<typeof vi.fn>; subscribe: ReturnType<typeof vi.fn> } };
beforeEach(() => {
  H.native = false; localStorage.clear(); window.history.replaceState({}, "", "/en/app");
  Object.defineProperty(window, "isSecureContext", { configurable: true, value: true });
  vi.stubGlobal("PushManager", function() {});
  vi.stubGlobal("Notification", { permission: "default", requestPermission: vi.fn(async () => "granted") });
  subscription = { options: { applicationServerKey: new Uint8Array([1, 2, 3]).buffer }, toJSON: () => ({ endpoint: "https://push.example.test/endpoint", keys: { p256dh: "key", auth: "auth" } }), unsubscribe: vi.fn(async () => true) };
  registration = { pushManager: { getSubscription: vi.fn(async () => subscription), subscribe: vi.fn(async () => subscription) } };
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { ready: Promise.resolve(registration), register: vi.fn(async () => registration), getRegistration: vi.fn(async () => registration), addEventListener: vi.fn(), removeEventListener: vi.fn() } });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: true })));
});
afterEach(async () => { await syncPushAccount(null, "en"); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); delete window.Capacitor; });
describe("native and web device registration", () => {
  it("never prompts while listeners or the account session are attached", async () => {
    const stop = installPushTapListeners(() => {});
    await syncPushAccount("person", "en");
    expect(Notification.requestPermission).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled(); stop();
  });
  it("requests web permission only on explicit enable and reports registration only after the server accepts", async () => {
    await syncPushAccount("person", "en");
    registration.pushManager.getSubscription.mockResolvedValueOnce(null);
    await enablePushNotifications({ locale: "ko", webVapidPublicKey: "AQID" });
    expect(Notification.requestPermission).toHaveBeenCalledOnce();
    expect(navigator.serviceWorker.register).toHaveBeenCalledWith("/bty-push-sw.js", { scope: "/" });
    expect(registration.pushManager.subscribe).toHaveBeenCalledWith(expect.objectContaining({ userVisibleOnly: true }));
    const body = JSON.parse((fetch as ReturnType<typeof vi.fn>).mock.calls[0][1].body);
    expect(body).toMatchObject({ transport: "webpush", locale: "ko", subscription: subscription.toJSON() });
    expect(body.installationId).toMatch(/^[a-f0-9-]{36}$/); expect(body).not.toHaveProperty("userId");
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ ok: false, code: "push_not_configured" }, { status: 503 }));
    await expect(enablePushNotifications({ locale: "en", webVapidPublicKey: "AQID" })).rejects.toThrow("registration_failed");
  });
  it("explicit reconnect replaces an endpoint restricted to the previous VAPID key", async () => {
    await syncPushAccount("person", "en");
    subscription.options.applicationServerKey = new Uint8Array([9, 8, 7]).buffer;
    const replacement = { ...subscription, options: { applicationServerKey: new Uint8Array([1, 2, 3]).buffer }, toJSON: () => ({ endpoint: "https://push.example.test/new-key-endpoint", keys: { p256dh: "new-key", auth: "new-auth" } }) };
    registration.pushManager.subscribe.mockResolvedValueOnce(replacement);
    await enablePushNotifications({ locale: "en", webVapidPublicKey: "AQID" });
    expect(subscription.unsubscribe).toHaveBeenCalledOnce();
    expect(registration.pushManager.subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: new Uint8Array([1, 2, 3]) });
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body)).subscription.endpoint).toBe("https://push.example.test/new-key-endpoint");
  });
  it("does not replace an existing endpoint already bound to the current VAPID key", async () => {
    await syncPushAccount("person", "en");
    await enablePushNotifications({ locale: "en", webVapidPublicKey: "AQID" });
    expect(subscription.unsubscribe).not.toHaveBeenCalled(); expect(registration.pushManager.subscribe).not.toHaveBeenCalled();
  });
  it("account replacement while permission waits cannot unsubscribe or register the next account's device", async () => {
    await syncPushAccount("account-A", "en");
    let allow!: (permission: NotificationPermission) => void;
    vi.mocked(Notification.requestPermission).mockImplementationOnce(() => new Promise(resolve => { allow = resolve; }));
    const enabling = enablePushNotifications({ locale: "en", webVapidPublicKey: "AQID" }).catch(error => error.message);
    await syncPushAccount("account-B", "en"); allow("granted");
    expect(await enabling).toBe("account_changed"); expect(subscription.unsubscribe).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
  });
  it("an active binding conflict stays a failed registration and never triggers destructive DELETE recovery", async () => {
    await syncPushAccount("person", "en");
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ ok: false, code: "binding_conflict" }, { status: 409 }));
    await expect(enablePushNotifications({ locale: "en", webVapidPublicKey: "AQID" })).rejects.toThrow("registration_failed");
    expect(vi.mocked(fetch).mock.calls.map(([, init]) => init?.method)).toEqual(["POST"]);
    expect(subscription.unsubscribe).not.toHaveBeenCalled();
  });
  it("does not subscribe, fetch or claim registration after permission denial", async () => {
    await syncPushAccount("person", "en");
    vi.mocked(Notification.requestPermission).mockResolvedValueOnce("denied");
    await expect(enablePushNotifications({ locale: "en", webVapidPublicKey: "AQID" })).rejects.toThrow("permission_denied");
    expect(fetch).not.toHaveBeenCalled(); expect(navigator.serviceWorker.register).not.toHaveBeenCalled();
  });
  it("rebinds a granted existing subscription to the new authenticated session without another prompt", async () => {
    Object.defineProperty(Notification, "permission", { value: "granted" });
    await syncPushAccount("account-A", "en"); await syncPushAccount("account-B", "ko");
    expect(fetch).toHaveBeenCalledTimes(2);
    const bodies = vi.mocked(fetch).mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
    expect(bodies[0].installationId).toBe(bodies[1].installationId);
    expect(bodies.map(b => b.locale)).toEqual(["en", "ko"]);
    expect(Notification.requestPermission).not.toHaveBeenCalled();
  });
  it("blocks teardown when authenticated server revocation fails", async () => {
    await syncPushAccount("person", "en");
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ ok: false }, { status: 503 }));
    await expect(revokePushBeforeLogout()).rejects.toThrow("push_subscription");
    expect(subscription.unsubscribe).not.toHaveBeenCalled();
  });
  it("does not claim clean logout after an unknown database registration outcome, and can recover by retry", async () => {
    await syncPushAccount("person", "en");
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ ok: false, code: "registration_unknown" }, { status: 503 }));
    await expect(enablePushNotifications({ locale: "en", webVapidPublicKey: "AQID" })).rejects.toThrow("registration_uncertain");
    await expect(revokePushBeforeLogout()).rejects.toThrow("push_subscription");
    expect(vi.mocked(fetch).mock.calls.map(([, init]) => init?.method)).toEqual(["POST"]);
    expect(subscription.unsubscribe).not.toHaveBeenCalled();
    await enablePushNotifications({ locale: "en", webVapidPublicKey: "AQID" });
    await revokePushBeforeLogout();
    expect(vi.mocked(fetch).mock.calls.map(([, init]) => init?.method)).toEqual(["POST", "POST", "DELETE"]);
  });
  it("drains an initial registration before DELETE so logout can revoke its newly assigned cookie", async () => {
    await syncPushAccount("person", "en");
    let release!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { release = resolve; });
    const methods: string[] = [];
    vi.mocked(fetch).mockImplementation(async (_url, init) => { methods.push(init?.method ?? "GET"); return init?.method === "POST" ? pending : Response.json({ ok: true }); });
    const enabling = enablePushNotifications({ locale: "en", webVapidPublicKey: "AQID" }).catch(error => error.message);
    await vi.waitFor(() => expect(methods).toEqual(["POST"]));
    const logout = revokePushBeforeLogout();
    await Promise.resolve(); expect(methods).toEqual(["POST"]); expect(subscription.unsubscribe).not.toHaveBeenCalled();
    release(Response.json({ ok: true }));
    await enabling; await logout;
    expect(methods).toEqual(["POST", "DELETE"]); expect(subscription.unsubscribe).toHaveBeenCalledOnce();
  });
  it("a registration wait timeout does not abort its request or claim a clean logout", async () => {
    await syncPushAccount("person", "en");
    vi.useFakeTimers();
    let release!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { release = resolve; });
    vi.mocked(fetch).mockImplementation(async (_url, init) => init?.method === "POST" ? pending : Response.json({ ok: true }));
    const enabling = enablePushNotifications({ locale: "en", webVapidPublicKey: "AQID" }).catch(error => error.message);
    await vi.advanceTimersByTimeAsync(0);
    const logout = revokePushBeforeLogout().catch(error => error.message);
    await vi.advanceTimersByTimeAsync(15000);
    expect(await enabling).toBe("registration_timeout"); expect(await logout).toBe("push_subscription");
    expect(vi.mocked(fetch).mock.calls).toHaveLength(1);
    expect(vi.mocked(fetch).mock.calls[0]?.[1]?.signal).toBeUndefined();
    expect(subscription.unsubscribe).not.toHaveBeenCalled();
    release(Response.json({ ok: true })); await vi.advanceTimersByTimeAsync(0); vi.useRealTimers();
  });
  it("iPhone browser requires a Home Screen app; Teams cannot register", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("iPhone Safari");
    expect(pushRuntime()).toBe("install");
    window.history.replaceState({}, "", "/teams"); expect(pushRuntime()).toBe("teams");
    await syncPushAccount("person", "en");
    await expect(enablePushNotifications({ locale: "en", webVapidPublicKey: "AQID" })).rejects.toThrow();
    expect(Notification.requestPermission).not.toHaveBeenCalled();
  });
  it("an explicit device disconnect stays paused across account sync until the person enables it again", async () => {
    Object.defineProperty(Notification, "permission", { value: "granted" });
    await syncPushAccount("account-A", "en");
    expect(fetch).toHaveBeenCalledTimes(1);
    await disconnectLocalPushDevice();
    await syncPushAccount("account-B", "en");
    expect(fetch).toHaveBeenCalledTimes(1);
    await enablePushNotifications({ locale: "en", webVapidPublicKey: "AQID" });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(localStorage.getItem("bty.push.paused.v1")).toBeNull();
  });
  it("native registers only after attaching its token listeners, using actual native installation/environment", async () => {
    H.native = true;
    const listeners = new Map<string, (v: unknown) => void>();
    const order: string[] = [];
    const push = { checkPermissions: vi.fn(async () => ({ receive: "denied" })), requestPermissions: vi.fn(async () => ({ receive: "granted" })), unregister: vi.fn(async () => {}), addListener: vi.fn(async (name: string, cb: (v: unknown) => void) => { order.push(name); listeners.set(name, cb); return { remove: vi.fn() }; }), register: vi.fn(async () => { order.push("register"); listeners.get("registration")?.({ value: "a".repeat(64) }); }) };
    window.Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios", Plugins: { PushNotifications: push, BTYPushInfo: { getInfo: async () => ({ installationId: ID, environment: "production" }) } } } as never;
    await syncPushAccount("person", "en"); expect(push.requestPermissions).not.toHaveBeenCalled();
    await enablePushNotifications({ locale: "en", webVapidPublicKey: null });
    expect(order).toEqual(["registration", "registrationError", "register"]);
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body))).toMatchObject({ installationId: ID, environment: "production", transport: "apns" });
  });
});
describe("push target is navigation only", () => {
  it("refuses a crafted URL/id/role and makes only a canonical local app path", () => {
    expect(parsePushTap({ notificationId: "https://evil.test" })).toBeNull();
    expect(parsePushTap({ notificationId: ID, href: "https://evil.test" })).toEqual({ notificationId: ID, locale: "en" });
    expect(pushDestinationPath({ kind: "saved", captureId: ID }, "ko")).toBe(`/ko/app?tab=today&view=saved&capture=${ID}`);
    expect(pushDestinationPath({ kind: "announcement", announcementId: ID, role: "recipient" }, "en")).toContain("announcementRole=recipient");
    expect(pushDestinationPath({ kind: "announcement", announcementId: ID, role: "admin" } as never, "en")).toBeNull();
  });
});
