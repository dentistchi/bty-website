/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import TrackingSent from "./TrackingSent";

vi.mock("@/lib/supabase", () => ({ supabase: null }));

function request(id: string, complete = 3) {
  return {
    id,
    hostFraming: `Request ${id}`,
    createdAt: "2026-12-16T12:00:00Z",
    previewText: null,
    sourceUrl: null,
    status: "active",
    trackingMode: "response",
    tracking: { targeted: 5, opened: complete, acknowledged: 0, responded: complete, remaining: 5 - complete },
    audience: Array.from({ length: 5 }, (_, index) => ({
      recipientId: `${id}-recipient-${index}`,
      display: `Recipient ${index + 1}`,
      trackingMode: "response",
      openedAt: index < complete ? "2026-12-16T12:00:00Z" : null,
      acknowledgedAt: null,
      responseSubmittedAt: index < complete ? "2026-12-16T12:00:00Z" : null,
      responseText: index < complete ? "Reviewed" : null,
    })),
    funnel: { announcedTo: 5, gotIt: 0, question: complete, needHelp: 0, noResponse: 5 - complete, notYetActivated: 0 },
    responders: { acknowledged: [], question: [], needHelp: [], noResponse: [] },
  };
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Sent Track requests on Today", () => {
  it("summarizes requests still waiting and keeps a settled request reachable behind the disclosure", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      Response.json({ ok: true, items: [request("waiting"), request("answered", 5)] }));
    vi.stubGlobal("fetch", fetchMock);
    render(<TrackingSent locale="en" compact />);
    const summary = await screen.findByText("Waiting for replies");
    expect(screen.getByText("1 request · 3 of 5 replied")).toBeTruthy();
    const disclosure = summary.closest("details");
    expect(disclosure?.open).toBe(false);

    fireEvent.click(summary);
    await waitFor(() => expect(disclosure?.open).toBe(true));
    expect(screen.getByText("Request answered")).toBeTruthy();
    expect(screen.getAllByText("View people")).toHaveLength(2);
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  });

  it("opens only the exact owned historical request with a return control", async () => {
    const onBack = vi.fn();
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) =>
      Response.json({ ok: true, items: url.endsWith("?scope=past")
        ? [{ ...request("requested"), status: "closed" }, request("other-past")]
        : [request("other-current")] }));
    vi.stubGlobal("fetch", fetchMock);
    render(<TrackingSent locale="en" focusRequest={{ announcementId: "requested", role: "host", occurrence: 1 }} onBack={onBack} />);

    expect(screen.getByRole("button", { name: "Back to Today" })).toBeTruthy();
    const detail = await screen.findByTestId("tracking-item");
    expect(detail.getAttribute("data-announcement")).toBe("requested");
    expect(screen.getAllByTestId("tracking-item")).toHaveLength(1);
    expect(screen.queryByText("Request other-current")).toBeNull();
    await waitFor(() => expect(screen.getByText("View people").closest("details")?.open).toBe(true));
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "/api/bty/announcements/host", "/api/bty/announcements/host?scope=past",
    ]);
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Back to Today" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("keeps the missing exact target visible as unavailable, with no unrelated request on screen", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: true, items: [request("unrelated")] })));
    render(<TrackingSent locale="ko" focusRequest={{ announcementId: "missing", role: "host", occurrence: 1 }} onBack={() => {}} />);
    expect(await screen.findByTestId("tracking-unavailable")).toBeTruthy();
    expect(screen.queryByTestId("tracking-item")).toBeNull();
    expect(screen.getByRole("button", { name: "Today로 돌아가기" })).toBeTruthy();
  });
});
