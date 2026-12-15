/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BTY_SHELL_DESTINATION_EVENT } from "@/domain/teams/btyDestination";
import type { SavedCaptureFocus } from "@/domain/push/savedPushTarget";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => "/en/app", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/components/LangSwitch", () => ({ LangSwitch: () => null }));
vi.mock("./TodayHome", () => ({ default: () => <div data-testid="today-surface"/> }));
vi.mock("./SavedForLater", () => ({ default: ({focusRequest}:{focusRequest?:SavedCaptureFocus|null}) => <div data-testid="saved-focus">{JSON.stringify(focusRequest??null)}</div> }));
vi.mock("./LearnHeader", () => ({ default: () => null }));
vi.mock("@/components/foundry/event-rooms/FoundryEventRooms", () => ({ default: () => <div data-testid="learn-surface"/> }));
import BtyDailyAppShell from "./BtyDailyAppShell";
const id = "12345678-1234-4123-8123-123456789abc";
afterEach(() => { cleanup();vi.unstubAllGlobals();window.history.replaceState({},"","/"); });

describe("saved push opens the app's exact owned list destination", () => {
  it("uses the same target parser for cold app entry and a resumed notification", async () => {
    vi.stubGlobal("fetch",vi.fn(async()=>Response.json({ok:true,items:[]})));
    window.history.replaceState({},"",`/en/app?tab=today&view=saved&capture=${id}&diag=1`);
    render(<BtyDailyAppShell locale="en" runtime="web"/>);
    const first=JSON.parse((await screen.findByTestId("saved-focus")).textContent!);
    expect(first.captureId).toBe(id);
    expect(window.location.search).toBe("?diag=1");
    fireEvent.click(screen.getByRole("button",{name:"Learn"}));
    expect(screen.getByTestId("learn-surface")).toBeTruthy();
    window.history.replaceState({},"",`/en/app?tab=today&view=saved&capture=${id}`);
    fireEvent(window,new Event(BTY_SHELL_DESTINATION_EVENT));
    await waitFor(()=>expect(JSON.parse(screen.getByTestId("saved-focus").textContent!).occurrence).toBeGreaterThan(first.occurrence));
    expect(window.location.pathname).toBe("/en/app");
  });

  it("does not open a focused saved card for a malformed target", async () => {
    vi.stubGlobal("fetch",vi.fn(async()=>Response.json({ok:true,items:[]})));
    window.history.replaceState({},"","/en/app?tab=today&view=saved&capture=../../admin");
    render(<BtyDailyAppShell locale="en" runtime="web"/>);
    await screen.findByTestId("today-surface");
    expect(screen.queryByTestId("saved-focus")).toBeNull();
  });
});
