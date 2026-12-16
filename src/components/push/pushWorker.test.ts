import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";
const code = readFileSync(resolve(process.cwd(), "public/bty-push-sw.js"), "utf8");
function worker(windows: unknown[] = []) {
  const events: Record<string, (event: any) => void> = {};
  const showNotification = vi.fn(async () => {}), openWindow = vi.fn(async () => {});
  const self = { location: { origin: "https://arena.btydaily.com" }, registration: { showNotification }, clients: { matchAll: async () => windows, openWindow }, addEventListener: (name: string, fn: (e: any) => void) => { events[name] = fn; } };
  vm.runInNewContext(code, { self, URL });
  return { events, showNotification, openWindow };
}
const ID = "12345678-1234-4123-8123-123456789abc";
describe("content-free PWA notification worker", () => {
  it("shows one generic visible notification immediately and copies only the opaque validated id", async () => {
    const w = worker(); let task: Promise<unknown> | undefined;
    w.events.push({ data: { json: () => ({ notificationId: ID, locale: "ko", href: "https://evil.test", body: "Private patient details" }) }, waitUntil: (p: Promise<unknown>) => { task = p; } }); await task;
    expect(w.showNotification).toHaveBeenCalledOnce();
    const [title, options] = w.showNotification.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(title).toBe("BTY"); expect(options.data).toEqual({ notificationId: ID }); expect(JSON.stringify(options)).not.toContain("Private patient");
    expect(Object.keys(w.events)).toEqual(["push", "notificationclick"]);
  });
  it("malformed payload still shows a visible generic notification without an unsafe destination", async () => {
    const w = worker(); let task: Promise<unknown> | undefined;
    w.events.push({ data: { json: () => { throw new Error("bad"); } }, waitUntil: (p: Promise<unknown>) => { task = p; } }); await task;
    expect(w.showNotification).toHaveBeenCalledOnce(); expect((w.showNotification.mock.calls[0] as unknown as [string, { data: unknown }])[1].data).toEqual({});
    w.events.notificationclick({ notification: { data: { notificationId: "https://evil.test" }, lang: "ko", close: vi.fn() }, waitUntil: (p: Promise<unknown>) => { task = p; } }); await task;
    expect(w.openWindow).toHaveBeenCalledWith("/ko/app?tab=today");
  });
  it("focuses an owned app window and passes only a validated intent; never Teams or a foreign window", async () => {
    const foreign = { url: "https://evil.test/en/app", postMessage: vi.fn(), focus: vi.fn() };
    const teams = { url: "https://arena.btydaily.com/teams", postMessage: vi.fn(), focus: vi.fn() };
    const app = { url: "https://arena.btydaily.com/en/app", postMessage: vi.fn(), focus: vi.fn(async () => {}) };
    const w = worker([foreign, teams, app]); let task: Promise<unknown> | undefined;
    w.events.notificationclick({ notification: { data: { notificationId: ID, href: "https://evil.test" }, lang: "en", close: vi.fn() }, waitUntil: (p: Promise<unknown>) => { task = p; } }); await task;
    expect(app.postMessage).toHaveBeenCalledWith({ type: "BTY_PUSH_OPEN", notificationId: ID, locale: "en" });
    expect(app.focus).toHaveBeenCalledOnce(); expect(teams.focus).not.toHaveBeenCalled(); expect(foreign.focus).not.toHaveBeenCalled(); expect(w.openWindow).not.toHaveBeenCalled();
  });
  it("cold tap opens a canonical app address and cannot open a supplied external href", async () => {
    const w = worker(); let task: Promise<unknown> | undefined;
    w.events.notificationclick({ notification: { data: { notificationId: ID, href: "https://evil.test" }, lang: "en", close: vi.fn() }, waitUntil: (p: Promise<unknown>) => { task = p; } }); await task;
    expect(w.openWindow).toHaveBeenCalledWith(`/en/app?notification=${ID}`);
  });
});
