/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import NeedsYourResponse from "./NeedsYourResponse";
import TrackingSent from "./TrackingSent";
import { summariseTracking } from "@/domain/announcement/trackingEvidence";
import { summariseAnnouncement } from "@/domain/announcement/trackedAnnouncement";
vi.mock("@/lib/supabase", () => ({ supabase: null }));
const ID = "12345678-1234-4123-8123-123456789abc";
const OTHER = "87654321-1234-4123-8123-123456789abc";
const target = { announcementId: ID, role: "recipient" as const, occurrence: 1 };
const item = { announcementId: ID, recipientId: "own-row", hostFraming: "Please confirm Friday's schedule", sourceUrl: "https://teams.microsoft.com/l/message/source/123", trackingMode: "response", openedAt: null, acknowledgedAt: null, responseSubmittedAt: null };
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
describe("notification opens the exact owned Track", () => {
  it("shows the requested content, records only open, then keeps the completed response from owned Past", async () => {
    let submitted = false;
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/evidence")) {
        const action = JSON.parse(String(init?.body));
        if (action.action === "respond") submitted = true;
        return Response.json({ ok: true });
      }
      if (url.includes("scope=past")) return Response.json({ ok: true, items: [{ ...item, responseSubmittedAt: "now" }, { ...item, announcementId: OTHER, hostFraming: "Unrelated past request" }] });
      return Response.json({ ok: true, items: submitted ? [] : [item] });
    });
    vi.stubGlobal("fetch", fetch);
    render(<NeedsYourResponse locale="en" focusRequest={target} />);
    expect(await screen.findByText(item.hostFraming)).toBeTruthy();
    expect(document.activeElement?.getAttribute("data-announcement")).toBe(ID);
    await waitFor(() => expect(fetch.mock.calls.filter(([url]) => url.endsWith("/evidence"))).toHaveLength(1));
    expect(JSON.parse(String(fetch.mock.calls.find(([url]) => url.endsWith("/evidence"))?.[1]?.body))).toEqual({ action: "open" });
    expect(screen.getByRole("link").getAttribute("href")).toBe(item.sourceUrl);
    fireEvent.change(screen.getByLabelText("Your response"), { target: { value: "Yes, Friday is confirmed" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit response" }));
    await screen.findByText("Completed");
    expect(screen.getByText(item.hostFraming)).toBeTruthy();
    expect(screen.queryByText("Unrelated past request")).toBeNull();
    const writes = fetch.mock.calls.filter(([url]) => url.endsWith("/evidence")).map(([, init]) => JSON.parse(String(init?.body)));
    expect(writes).toEqual([{ action: "open" }, { action: "respond", text: "Yes, Friday is confirmed" }]);
  });
  it("does not fabricate or open a missing or foreign request", async () => {
    const fetch = vi.fn(async (_url: string) => Response.json({ ok: true, items: [] }));
    vi.stubGlobal("fetch", fetch);
    render(<NeedsYourResponse locale="en" focusRequest={target} />);
    await screen.findByTestId("announcement-unavailable");
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/api/bty/announcements/mine", "/api/bty/announcements/mine?scope=past"]);
    expect(screen.queryByTestId("announcement-evidence")).toBeNull();
  });
  it("the host link expands only its owned Track and refreshes canonical response counts", async () => {
    let answered = false;
    const hostItem = (id: string) => {
      const audience = [{ trackingMode: "response" as const, openedAt: "now", acknowledgedAt: null, responseSubmittedAt: answered ? "now" : null, recipientId: "own-recipient", display: "Alex", responseText: answered ? "Yes" : null }];
      return { id, hostFraming: id === ID ? "Friday schedule" : "Other request", previewText: null, sourceUrl: null, createdAt: "2026-12-15T12:00:00Z", status: "active", trackingMode: "response", tracking: summariseTracking(1, audience), audience, funnel: summariseAnnouncement(1, [{ boundUserId: "user", response: null }]), responders: { acknowledged: [], question: [], needHelp: [], noResponse: [] } };
    };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: true, items: [hostItem(OTHER), hostItem(ID)] })));
    render(<TrackingSent locale="en" focusRequest={{ ...target, role: "host" }} />);
    await screen.findByText("Friday schedule");
    const cards = screen.getAllByTestId("tracking-item");
    expect(cards[0]?.getAttribute("data-focused")).toBe("0");
    expect(cards[0]?.querySelector("details")?.open).toBe(false);
    expect(cards[1]?.getAttribute("data-focused")).toBe("1");
    await waitFor(() => expect(cards[1]?.querySelector("details")?.open).toBe(true));
    expect(document.activeElement).toBe(cards[1]);
    expect(within(cards[1]!).getByTestId("tracking-progress").textContent).toBe("0 of 1 replied");
    answered = true;
    fireEvent.click(screen.getByRole("button", { name: "Refresh responses" }));
    await waitFor(() => expect(within(cards[1]!).getByTestId("tracking-progress").textContent).toBe("1 of 1 replied"));
    expect(within(cards[1]!).getByText("Yes")).toBeTruthy();
  });
  it("host return-to-app refreshes once when focus and visibility events arrive together", async () => {
    let now = 10000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const fetch = vi.fn(async () => Response.json({ ok: true, items: [] }));
    vi.stubGlobal("fetch", fetch);
    render(<TrackingSent locale="en" />);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    now += 2000;
    fireEvent(window, new Event("focus"));
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    cleanup();
    now += 2000;
    fireEvent(window, new Event("focus"));
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
