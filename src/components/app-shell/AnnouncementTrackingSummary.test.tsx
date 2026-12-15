/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import AnnouncementTrackingSummary from "./AnnouncementTrackingSummary";
import { summariseTracking, type TrackingEvidence } from "@/domain/announcement/trackingEvidence";

afterEach(()=>{cleanup();vi.unstubAllGlobals();});
const row = { trackingMode: "acknowledgment", openedAt: null, acknowledgedAt: null,
  responseSubmittedAt: null, recipientId: "recipient", display: "Alex", responseText: null } as const;

describe("a glanceable Track summary", () => {
  it.each(["en", "ko"] as const)("%s shows completion and keeps evidence details collapsed", locale => {
    const audience = [{ ...row, openedAt: "time" }];
    const { container } = render(<AnnouncementTrackingSummary counts={summariseTracking(1, audience)} audience={audience} locale={locale} />);
    expect(screen.getByTestId("tracking-progress").textContent)
      .toBe(locale === "ko" ? "1명 중 0명 확인 완료" : "0 of 1 confirmed");
    expect(screen.getByTestId("tracking-pending").textContent)
      .toBe(locale === "ko" ? "확인 대기 1명" : "1 awaiting confirmation");
    const details = container.querySelector("details")!;
    expect(details.open).toBe(false);
    expect(container.querySelector("dl")).toBeNull();
    fireEvent.click(screen.getByText(locale === "ko" ? "사람별 보기" : "View people"));
    expect(details.open).toBe(true);
    expect(screen.getByText("Alex")).toBeTruthy();
  });

  it("opening or acknowledging does not complete a requested reply", () => {
    const audience = [{ ...row, trackingMode: "response" as const, openedAt: "time", acknowledgedAt: "time" }];
    render(<AnnouncementTrackingSummary counts={summariseTracking(1, audience)} audience={audience} locale="en" />);
    expect(screen.getByTestId("tracking-progress").textContent).toBe("0 of 1 replied");
    expect(screen.getByTestId("tracking-pending").textContent).toBe("1 awaiting reply");
  });

  it("finishes only when each person's required action is recorded", () => {
    const audience = [{ ...row, acknowledgedAt: "time" }];
    render(<AnnouncementTrackingSummary counts={summariseTracking(1, audience)} audience={audience} locale="en" />);
    expect(screen.getByTestId("tracking-progress").textContent).toBe("1 of 1 confirmed");
    expect(screen.getByTestId("tracking-pending").textContent).toBe("All confirmed");
  });

  it("does not label a mixed audience as one kind of action", () => {
    const audience: (TrackingEvidence & { recipientId: string; display: string | null; responseText: string | null })[] = [
      { ...row, acknowledgedAt: "time" }, { ...row, recipientId: "other", trackingMode: "response" },
    ];
    render(<AnnouncementTrackingSummary counts={summariseTracking(2, audience)} audience={audience} locale="en" />);
    expect(screen.getByTestId("tracking-progress").textContent).toBe("1 of 2 completed");
  });

  it("opens exactly one person's response conversation and refreshes the host after a reply", async () => {
    const fetch=vi.fn(async(_url:unknown,_init?:RequestInit)=>new Response(JSON.stringify({ok:true,role:"HOST",messages:[]})));
    vi.stubGlobal("fetch",fetch);
    const changed=vi.fn();
    const audience=[
      {...row,recipientId:"alex",display:"Alex",trackingMode:"response" as const,responseText:"Alex's first answer",responseSubmittedAt:"2026-12-15T10:00:00Z",unreadCount:1},
      {...row,recipientId:"bo",display:"Bo",trackingMode:"response" as const,responseText:"Bo's first answer",responseSubmittedAt:"2026-12-15T10:01:00Z",unreadCount:0},
    ];
    render(<AnnouncementTrackingSummary counts={summariseTracking(2,audience)} audience={audience} locale="en" onChanged={changed}/>);
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByText("Open conversation")[0]);
    await screen.findByTestId("track-reply-input");
    expect(screen.getByTestId("announcement-conversation").getAttribute("data-recipient")).toBe("alex");
    expect(fetch.mock.calls[0][0]).toBe("/api/bty/announcements/recipients/alex/thread");
    fireEvent.click(screen.getByText("Open conversation"));
    await waitFor(()=>expect(screen.getByTestId("track-conversation").getAttribute("data-recipient")).toBe("bo"));
    expect(screen.getAllByTestId("announcement-conversation")).toHaveLength(1);
    fireEvent.change(screen.getByTestId("track-reply-input"),{target:{value:"Thank you, Bo"}});
    fireEvent.click(screen.getByTestId("track-reply-send"));
    await waitFor(()=>expect(fetch.mock.calls.filter(([,init])=>init?.method==="POST")).toHaveLength(1));
    expect(fetch.mock.calls.find(([,init])=>init?.method==="POST")?.[0]).toBe("/api/bty/announcements/recipients/bo/thread");
    expect(changed).toHaveBeenCalled();
  });

  it("opens a closed response conversation for reading without a composer", async () => {
    vi.stubGlobal("fetch",vi.fn(async()=>new Response(JSON.stringify({ok:true,role:"HOST",messages:[]}))));
    const audience=[{...row,trackingMode:"response" as const,responseText:"Recorded answer",responseSubmittedAt:"2026-12-15T10:00:00Z"}];
    render(<AnnouncementTrackingSummary counts={summariseTracking(1,audience)} audience={audience} locale="en" readOnly/>);
    fireEvent.click(screen.getByText("Open conversation"));
    await screen.findByTestId("track-conversation");
    expect(screen.getByText("Recorded answer")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});
