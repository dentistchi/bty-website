/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BTY_SHELL_DESTINATION_EVENT } from "@/domain/teams/btyDestination";
import type { AnnouncementFocusRequest } from "@/domain/teams/announcementTarget";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => "/teams", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/components/LangSwitch", () => ({ LangSwitch: () => null }));
vi.mock("@/components/app-shell/TodayHome", () => ({ default: ({ announcementFocus, onCloseAnnouncement }: {
  announcementFocus?: AnnouncementFocusRequest | null; onCloseAnnouncement?: () => void;
}) => <><div data-testid="focus-request">{JSON.stringify(announcementFocus ?? null)}</div>
  {announcementFocus ? <button onClick={onCloseAnnouncement}>Back to Today</button> : null}</> }));
vi.mock("@/components/app-shell/LearnHeader", () => ({ default: () => null }));
vi.mock("@/components/foundry/event-rooms/FoundryEventRooms", () => ({ default: () => <div data-testid="learning-surface" /> }));
import BtyDailyAppShell from "./BtyDailyAppShell";
const ID = "12345678-1234-4123-8123-123456789abc";
const HOST = "87654321-1234-4123-8123-123456789abc";
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState({}, "", "/"); });
const current = () => JSON.parse(screen.getByTestId("focus-request").textContent!);
describe("same Track interpreter for Teams and the iPhone app shell", () => {
  it("preserves the exact recipient target from the webUrl fallback without leaving /teams", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: true, items: [] })));
    window.history.replaceState({}, "", `/teams?tab=today&announcement=${ID}&announcementRole=recipient&diag=1`);
    render(<BtyDailyAppShell locale="en" runtime="teams" />);
    await waitFor(() => expect(current()?.announcementId).toBe(ID));
    expect(current()?.role).toBe("recipient");
    expect(window.location.pathname).toBe("/teams");
    expect(window.location.search).toBe("?diag=1");
    const firstOccurrence = current().occurrence;
    expect(screen.queryByRole("button", { name: "Learn" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to Today" }));
    expect(current()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Learn" }));
    expect(screen.getByTestId("learning-surface")).toBeTruthy();
    window.history.replaceState({}, "", `/teams?tab=today&announcement=${HOST}&announcementRole=host`);
    fireEvent(window, new Event(BTY_SHELL_DESTINATION_EVENT));
    await waitFor(() => expect(current()?.announcementId).toBe(HOST));
    expect(current()?.role).toBe("host");
    expect(current()?.occurrence).toBeGreaterThan(firstOccurrence);
    const secondOccurrence = current().occurrence;
    window.history.replaceState({}, "", `/teams?tab=today&announcement=${HOST}&announcementRole=host`);
    fireEvent(window, new Event(BTY_SHELL_DESTINATION_EVENT));
    await waitFor(() => expect(current()?.occurrence).toBeGreaterThan(secondOccurrence));
    expect(window.location.pathname).toBe("/teams");
  });
  it("opens the same recipient request from the app route and returns to Today", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: true, items: [] })));
    window.history.replaceState({}, "", `/en/app?tab=today&announcement=${ID}&announcementRole=recipient`);
    render(<BtyDailyAppShell locale="en" runtime="web" />);
    await waitFor(() => expect(current()).toMatchObject({ announcementId: ID, role: "recipient" }));
    expect(window.location.pathname).toBe("/en/app");
    expect(window.location.search).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Back to Today" }));
    expect(current()).toBeNull();
    expect(screen.getByRole("button", { name: "Today" })).toBeTruthy();
  });
  it("a malformed request cannot create a focused card or become another route", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: true, items: [] })));
    window.history.replaceState({}, "", "/teams?tab=today&announcement=../../../admin&announcementRole=host");
    render(<BtyDailyAppShell locale="en" runtime="teams" />);
    await screen.findByTestId("focus-request");
    expect(current()).toBeNull();
    expect(window.location.pathname).toBe("/teams");
  });
});
