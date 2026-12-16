/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
const H = vi.hoisted(() => ({ listener: null as ((tap: any) => void) | null, sync: vi.fn(async () => {}), reset: vi.fn(async () => {}) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/en/app" }));
vi.mock("@/lib/native/pushNotifications", async original => ({ ...await original<typeof import("@/lib/native/pushNotifications")>(), pushRuntime: () => "web", installPushTapListeners: (fn: any) => { H.listener = fn; return () => { H.listener = null; }; }, syncPushAccount: H.sync, resetPushClientForLogout: H.reset }));
import { PushControllerCore } from "./PushController";
import { BTY_SHELL_DESTINATION_EVENT } from "@/domain/teams/btyDestination";
const ID = "12345678-1234-4123-8123-123456789abc";
afterEach(() => { cleanup(); sessionStorage.clear(); vi.unstubAllGlobals(); window.history.replaceState({}, "", "/"); H.sync.mockClear(); H.reset.mockClear(); });
describe("a notification waits for real authentication and opens owned app state", () => {
  it("retains a cold notification through auth delay and never acknowledges/responds", async () => {
    window.history.replaceState({}, "", `/en/app?notification=${ID}`);
    const fetch = vi.fn(async (_url: string) => Response.json({ ok: true, destination: { kind: "saved", captureId: ID }, locale: "en" })); vi.stubGlobal("fetch", fetch);
    const event = vi.fn(); window.addEventListener(BTY_SHELL_DESTINATION_EVENT, event);
    const view = render(<PushControllerCore userId={null} loading={true} unreachable={false} pathname="/en/app" />);
    expect(fetch).not.toHaveBeenCalled();
    view.rerender(<PushControllerCore userId="person" loading={false} unreachable={true} pathname="/en/app" />);
    expect(fetch).not.toHaveBeenCalled();
    view.rerender(<PushControllerCore userId="person" loading={false} unreachable={false} pathname="/en/app" />);
    await waitFor(() => expect(window.location.search).toContain("view=saved"));
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([`/api/bty/push/notifications/${ID}`]);
    expect(event).toHaveBeenCalledOnce(); window.removeEventListener(BTY_SHELL_DESTINATION_EVENT, event);
    expect(sessionStorage.getItem("bty.push.pending.v1")).toBeNull();
  });
  it("a foreign/deleted notification cannot fabricate content or navigate to a supplied href", async () => {
    window.history.replaceState({}, "", "/en/app");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: false, href: "https://evil.test" }, { status: 404 })));
    render(<PushControllerCore userId="other-person" loading={false} unreachable={false} pathname="/en/app" />);
    H.listener?.({ notificationId: ID, locale: "en" });
    await screen.findByRole("status"); expect(window.location.search).toBe("");
  });
  it("switches the authenticated binding without unsubscribing the existing authorized device", async () => {
    window.history.replaceState({}, "", "/en/app");
    vi.stubGlobal("fetch", vi.fn());
    const view = render(<PushControllerCore userId="account-A" loading={false} unreachable={false} pathname="/en/app" />);
    view.rerender(<PushControllerCore userId="account-B" loading={false} unreachable={false} pathname="/en/app" />);
    await waitFor(() => expect(H.sync).toHaveBeenLastCalledWith("account-B", "en"));
    expect(H.reset).not.toHaveBeenCalled();
  });
  it("SDK tap during OAuth remains pending without interrupting code exchange", async () => {
    window.history.replaceState({}, "", "/en/auth/callback?code=opaque");
    vi.stubGlobal("fetch", vi.fn());
    render(<PushControllerCore userId="person" loading={false} unreachable={false} pathname="/en/auth/callback" />);
    H.listener?.({ notificationId: ID, locale: "ko" });
    await waitFor(() => expect(sessionStorage.getItem("bty.push.pending.v1")).toContain(ID));
    expect(fetch).not.toHaveBeenCalled(); expect(window.location.search).toBe("?code=opaque");
    fireEvent(window, new Event("bty:push-session-cleared"));
    expect(sessionStorage.getItem("bty.push.pending.v1")).toBeNull();
  });
});
