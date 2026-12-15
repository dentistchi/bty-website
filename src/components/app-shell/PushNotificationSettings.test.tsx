/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
const H = vi.hoisted(() => ({ runtime: "native", enable: vi.fn(async () => {}), reset: vi.fn(async () => {}) }));
vi.mock("@/lib/native/pushNotifications", () => ({ pushRuntime: () => H.runtime, enablePushNotifications: H.enable, disconnectLocalPushDevice: H.reset, PUSH_CLIENT_CHANGED: "bty:push-client-changed" }));
import PushNotificationSettings from "./PushNotificationSettings";
import { installTeamsFrameContainment } from "@/lib/bty/teams/teamsTabTransport";
const preferences = { enabled: true, saved: true, requests: true, replies: true };
afterEach(() => { cleanup(); H.runtime = "native"; H.enable.mockReset().mockResolvedValue(undefined); H.reset.mockClear(); vi.unstubAllGlobals(); });
function setup(options: { configured?: boolean; registered?: boolean; denied?: boolean } = {}) {
  let registered = options.registered ?? false;
  H.enable.mockImplementation(async () => { if (options.denied) throw new Error("denied"); registered = true; });
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/config")) return Response.json({ ok: true, enabled: true, nativeConfigured: options.configured !== false, webConfigured: options.configured !== false, webVapidPublicKey: "AQID" });
    if (init?.method) return Response.json({ ok: true });
    return Response.json({ ok: true, preferences, currentDeviceRegistered: registered, configured: { native: options.configured !== false, web: options.configured !== false } });
  }); vi.stubGlobal("fetch", fetch); return fetch;
}
describe("Me notification settings", () => {
  it("does not request permission on mount, then reflects only accepted server registration", async () => {
    setup(); render(<PushNotificationSettings locale="en" />);
    const enable = await screen.findByRole("button", { name: "Enable on this device" });
    await waitFor(() => expect((enable as HTMLButtonElement).disabled).toBe(false));
    expect(H.enable).not.toHaveBeenCalled();
    fireEvent.click(enable);
    await screen.findByText("This device is connected.");
    expect(H.enable).toHaveBeenCalledWith({ locale: "en", webVapidPublicKey: "AQID" });
  });
  it("denial remains unregistered with an actionable error", async () => {
    setup({ denied: true }); render(<PushNotificationSettings locale="en" />);
    const enable = await screen.findByRole("button", { name: "Enable on this device" });
    await waitFor(() => expect((enable as HTMLButtonElement).disabled).toBe(false)); fireEvent.click(enable);
    await screen.findByRole("alert"); expect(screen.queryByText("This device is connected.")).toBeNull();
  });
  it("does not prompt when the provider is not configured", async () => {
    setup({ configured: false }); render(<PushNotificationSettings locale="en" />);
    await screen.findByText("Notification delivery isn't configured yet.");
    expect((screen.getByRole("button", { name: "Enable on this device" }) as HTMLButtonElement).disabled).toBe(true);
    expect(H.enable).not.toHaveBeenCalled();
  });
  it.each(["en", "ko"])("Teams installation help uses the explicit host opener for the %s page", async locale => {
    H.runtime = "teams";
    const fetch = setup();
    const openExternally = vi.fn(); const applyInShell = vi.fn();
    const removeContainment = installTeamsFrameContainment(openExternally, applyInShell);
    try {
      render(<PushNotificationSettings locale={locale} />);
      const link = await screen.findByRole("link", { name: locale === "ko" ? "설치 안내" : "Installation options" });
      expect(link.getAttribute("href")).toBe(`/${locale}/install`);
      expect(link.getAttribute("target")).toBeNull();
      fireEvent.click(link);
      expect(openExternally).toHaveBeenCalledWith(`${window.location.origin}/${locale}/install`);
      expect(applyInShell).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled(); expect(H.enable).not.toHaveBeenCalled();
    } finally { removeContainment(); }
  });
  it("iPhone browser offers installation guidance without a fake installation or permission button", async () => {
    H.runtime = "install"; const fetch = setup(); render(<PushNotificationSettings locale="ko" />);
    expect(await screen.findByRole("link", { name: "iPhone 설치 안내" })).toHaveProperty("pathname", "/ko/install");
    expect(screen.queryByRole("button", { name: "이 기기 알림 켜기" })).toBeNull(); expect(fetch).not.toHaveBeenCalled();
  });
  it("disconnect fails visibly without unregistering local delivery or claiming success", async () => {
    const fetch = setup({ registered: true }); render(<PushNotificationSettings locale="en" />);
    const disconnect = await screen.findByRole("button", { name: "Disconnect this device" });
    fetch.mockResolvedValueOnce(Response.json({ ok: false }, { status: 503 })); fireEvent.click(disconnect);
    await screen.findByRole("alert"); expect(H.reset).not.toHaveBeenCalled(); expect(screen.getByText("This device is connected.")).toBeTruthy();
  });
});
