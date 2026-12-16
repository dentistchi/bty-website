/** @vitest-environment jsdom */
import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AnnouncementFocusRequest } from "@/domain/teams/announcementTarget";
import TodayHome from "./TodayHome";

vi.mock("@/lib/supabase", () => ({ supabase: null }));

const REPLY = "11111111-1111-4111-8111-111111111111";
const CONFIRM = "22222222-2222-4222-8222-222222222222";
function fixture() {
  return [
    { announcementId: REPLY, trackingMode: "response", hostFraming: "Opening checklist", sharedSourceText: "Check the supplies before opening.", recipientId: "reply-recipient" },
    { announcementId: CONFIRM, trackingMode: "acknowledgment", hostFraming: "Delivery schedule", sharedSourceText: "The supplies arrive on Thursday.", recipientId: "confirm-recipient" },
  ].map(row => ({
    ...row, sourceUrl: "https://teams.microsoft.com/l/message/test", hostDisplay: "Office lead",
    status: "active", hostAvailable: true, response: null, respondedAt: null,
    unreadCount: 0, messageCount: 0, openedAt: null as string | null,
    acknowledgedAt: null as string | null, responseSubmittedAt: null as string | null,
    responseText: null as string | null,
  }));
}

function renderToday() {
  function Surface() {
    const [focus, setFocus] = useState<AnnouncementFocusRequest | null>(null);
    return <TodayHome locale="en" announcementFocus={focus} onOpenSaved={() => {}}
      onOpenAnnouncement={announcementId => setFocus({ announcementId, occurrence: 1, role: "recipient" })}
      onCloseAnnouncement={() => setFocus(null)} />;
  }
  return render(<Surface />);
}

function stubRequests(summaryOk = true) {
  const rows = fixture();
  const evidence: { id: string; action: string; text?: string }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("/api/bty/announcements/mine")) return Response.json({ ok: true, items: rows });
    if (url.startsWith("/api/bty/announcements/host")) return Response.json({ ok: true, items: [] });
    if (url.includes("/evidence") && init?.method === "POST") {
      const row = rows.find(item => url.includes(item.announcementId))!;
      const body = JSON.parse(String(init.body)) as { action: string; text?: string };
      const time = "2026-12-16T18:00:00Z";
      evidence.push({ id: row.announcementId, ...body });
      if (body.action === "open") row.openedAt = time;
      if (body.action === "acknowledge") row.acknowledgedAt = time;
      if (body.action === "respond") {
        row.responseSubmittedAt = time;
        row.responseText = body.text ?? null;
      }
      return Response.json({ ok: true });
    }
    if (url === "/api/bty/action-capture/mine?summary=1") {
      return summaryOk ? Response.json({ ok: true, count: 5, nextReminderAt: null }) : new Response(null, { status: 503 });
    }
    if (url.includes("/api/me/today/brief")) return Response.json({ ok: true, reminders: [], hostAttention: [] });
    return Response.json({});
  }));
  return evidence;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Today opens the same focused Track detail for its explicit actions", () => {
  it("shows the prioritized request and keeps saved count separate, then submits a reply once", async () => {
    const evidence = stubRequests();
    renderToday();
    const lane = await screen.findByTestId("needs-your-response");
    expect(within(lane).getByRole("heading", { name: "2 requests need you" })).toBeTruthy();
    expect(within(lane).getAllByTestId("announcement-evidence")[0].textContent).toContain("Opening checklist");
    expect((await screen.findByTestId("today-saved-count")).textContent).toBe("5");
    expect(evidence).toEqual([]);

    fireEvent.click(within(lane).getByRole("button", { name: "Open & reply" }));
    const answer = await screen.findByRole("textbox", { name: "Your response" });
    expect(screen.queryByText("Delivery schedule")).toBeNull();
    expect(screen.queryByTestId("today-saved-entry")).toBeNull();
    expect(await screen.findByText("Check the supplies before opening.")).toBeTruthy();
    await waitFor(() => expect(evidence).toEqual([{ id: REPLY, action: "open" }]));
    fireEvent.change(answer, { target: { value: "We're ready for tomorrow." } });
    const send = screen.getByRole<HTMLButtonElement>("button", { name: "Submit response" });
    await waitFor(() => expect(send.disabled).toBe(false));
    fireEvent.click(send);
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Your response" })).toBeNull());
    expect(evidence).toEqual([{ id: REPLY, action: "open" }, { id: REPLY, action: "respond", text: "We're ready for tomorrow." }]);

    fireEvent.click(screen.getByRole("button", { name: "Back to Today" }));
    expect(await screen.findByRole("heading", { name: "1 request needs you" })).toBeTruthy();
  });

  it("offers an explicit acknowledgment and leaves a failed count unknown", async () => {
    const evidence = stubRequests(false);
    renderToday();
    const card = (await screen.findAllByTestId("announcement-evidence")).find(node => node.getAttribute("data-announcement") === CONFIRM)!;
    fireEvent.click(within(card).getByRole("button", { name: "View request" }));
    const confirm = await screen.findByRole<HTMLButtonElement>("button", { name: "I acknowledge" });
    expect(screen.queryByRole("textbox", { name: "Your response" })).toBeNull();
    await waitFor(() => expect(confirm.disabled).toBe(false));
    expect(evidence).toEqual([{ id: CONFIRM, action: "open" }]);
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.queryByRole("button", { name: "I acknowledge" })).toBeNull());
    expect(evidence).toEqual([{ id: CONFIRM, action: "open" }, { id: CONFIRM, action: "acknowledge" }]);
    fireEvent.click(screen.getByRole("button", { name: "Back to Today" }));
    expect(await screen.findByTestId("today-saved-entry")).toBeTruthy();
    expect(screen.queryByTestId("today-saved-count")).toBeNull();
  });
});
