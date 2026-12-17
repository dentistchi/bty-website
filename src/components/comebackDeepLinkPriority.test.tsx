/** @vitest-environment jsdom */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, act, cleanup, waitFor, fireEvent } from "@testing-library/react";

/**
 * SLICE 3.2L-R11.4E-R1 — the live failure the component tests missed.
 *
 * The R11.4E gates mounted ModuleBuilderShell alone. The real browser renders the LOCALE
 * LAYOUT, which also mounts <Comeback/> — a full-screen prompt whose primary action goes to
 * the last unlocked train day. That is what turned a draft deep link into /en/train/day/28,
 * and no component-level test could ever have seen it.
 */
const push = vi.fn();
let pathname = "/en/app";
vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useRouter: () => ({ push, replace: vi.fn() }),
}));
let authed = { user: { id: "u1" }, loading: false };
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => authed }));

import { Comeback } from "./Comeback";
import { COMEBACK_STORAGE_KEY } from "@/lib/utils";
import { getMessages } from "@/lib/i18n";
import { BTY_SHELL_DESTINATION_EVENT } from "@/domain/teams/btyDestination";

const FOUR_DAYS_AGO = () => String(Date.now() - 4 * 24 * 60 * 60 * 1000);
const DRAFT = "093b0361-7cc8-4688-9f93-396d60582501";

function visit(search: string, path = "/en/app") {
  pathname = path;
  window.history.replaceState(null, "", `${path}${search}`);
  window.localStorage.setItem(COMEBACK_STORAGE_KEY, FOUR_DAYS_AGO());
  render(<Comeback />);
}

beforeEach(() => {
  push.mockClear();
  pathname = "/en/app";
  window.localStorage.clear();
  authed = { user: { id: "u1" }, loading: false };
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected request")));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("[3.2L-R11.4E-R1] an explicit link outranks the resume prompt", () => {
  it("A: the draft review deep link is NOT interrupted, even after 4 days away", async () => {
    visit(`?tab=foundry&draft=${DRAFT}&view=review`);
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(push).not.toHaveBeenCalled();
  });

  it("B: an ordinary return with the same away-state still gets the prompt", async () => {
    visit("");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeTruthy());
  });

  it("every explicit in-shell target is protected, not just drafts", async () => {
    for (const q of [
      `?tab=foundry&draft=${DRAFT}`,
      "?tab=foundry&event=ev-1111111111111111&section=followups&focus=f-1111111111111111",
      "?tab=foundry&followup=abc1234567890123",
      "?tab=today&actionReview=abc1234567890123",
      "?tab=today&fieldAction=abc1234567890123",
    ]) {
      cleanup();
      visit(q);
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      expect(screen.queryByRole("dialog"), q).toBeNull();
    }
  });

  it("an empty or junk target param does not silently suppress the prompt", async () => {
    visit("?tab=foundry&draft=");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeTruthy());
  });

  it("a gate that defers the target keeps it protected (live: /en/legal/accept?return=…)", async () => {
    const target = encodeURIComponent(`/en/app?tab=foundry&draft=${DRAFT}&view=review`);
    visit(`?return=${target}`);
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a gate deferring an ordinary destination still gets the prompt", async () => {
    visit(`?return=${encodeURIComponent("/en/app")}`);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeTruthy());
  });

  it("the R11.4E-R2 matrix: every explicit destination outranks the prompt", async () => {
    const explicit = [
      `?tab=foundry&draft=${DRAFT}&view=review`,
      `?tab=foundry&draft=${DRAFT}`,
      "?tab=foundry&event=ev-1111111111111111&section=followups&focus=f-1111111111111111",
      `?return=${encodeURIComponent(`/en/app?tab=foundry&draft=${DRAFT}&view=review`)}`,
      `?next=${encodeURIComponent(`/en/app?tab=foundry&draft=${DRAFT}&view=review`)}`,
    ];
    for (const q of explicit) {
      cleanup();
      visit(q);
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      expect(screen.queryByRole("dialog"), q).toBeNull();
      expect(push, q).not.toHaveBeenCalled();
    }
    // …and an ordinary return is still an ordinary return.
    for (const q of ["", "?tab=today", `?return=${encodeURIComponent("/en/app")}`]) {
      cleanup();
      visit(q);
      await waitFor(() => expect(screen.queryByRole("dialog"), q).toBeTruthy());
    }
  });

  it("D: nothing navigates after the delayed effects settle", async () => {
    visit(`?tab=foundry&draft=${DRAFT}&view=review`);
    await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
    expect(push).not.toHaveBeenCalled();
    expect(window.location.pathname + window.location.search).toBe(`/en/app?tab=foundry&draft=${DRAFT}&view=review`);
  });
});

describe("returning to the current BTY Today", () => {
  it.each(["en", "ko"] as const)("%s: a restored session resumes Today, never the old Day 1", async (locale) => {
    // Reproduce the reported Day 1 route if the old train-progress lookup is used.
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true, json: async () => ({ todayUnlockedDay: 1 }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const dispatch = vi.spyOn(window, "dispatchEvent");
    visit("", `/${locale}/app`);
    const button = await screen.findByRole("button", {
      name: getMessages(locale).uxPhase1Stub.comebackResumeJourneyCta,
    });
    expect(push).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: BTY_SHELL_DESTINATION_EVENT })));
    expect(window.location.pathname + window.location.search).toBe(`/${locale}/app?tab=today`);
    expect(push).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens Today even when the legacy training endpoint would fail", async () => {
    const dispatch = vi.spyOn(window, "dispatchEvent");
    visit("");
    fireEvent.click(await screen.findByRole("button", {
      name: getMessages("en").uxPhase1Stub.comebackResumeJourneyCta,
    }));
    await waitFor(() => expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: BTY_SHELL_DESTINATION_EVENT })));
    expect(window.location.pathname + window.location.search).toBe("/en/app?tab=today");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("preserves the existing opt-in return event without reading train progress", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);
    const dispatch = vi.spyOn(window, "dispatchEvent");
    window.localStorage.setItem("bty_auth_token", "synthetic-return-event-token");
    visit("");
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", {
      name: getMessages("en").uxPhase1Stub.comebackResumeJourneyCta,
    }));
    await waitFor(() => expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: BTY_SHELL_DESTINATION_EVENT })));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("/api/journey/bounce-back", expect.objectContaining({ method: "POST" }));
  });

  it("dismissing the prompt neither navigates nor records a return event", async () => {
    window.localStorage.setItem("bty_auth_token", "synthetic-return-event-token");
    visit("");
    fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(push).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("labels the actual destination in both languages", () => {
    expect(getMessages("en").uxPhase1Stub.comebackResumeJourneyCta).toBe("Open Today");
    expect(getMessages("ko").uxPhase1Stub.comebackResumeJourneyCta).toBe("오늘 열기");
  });

  it.each([
    "?assignment=11111111-1111-4111-8111-111111111111",
    "?view=my-learning",
    "?view=my-learning&entry=11111111-1111-4111-8111-111111111111",
    "?view=reflections",
    "?tab=center&entry=11111111-1111-4111-8111-111111111111",
    `?announcement=${DRAFT}&announcementRole=recipient`,
    `?tab=today&view=saved&capture=${DRAFT}`,
    `?notification=${DRAFT}`,
    `?next=${encodeURIComponent("/ko/app?view=reflections")}`,
  ])("does not cover the requested destination: %s", async (search) => {
    visit(search);
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(push).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("an unsupported view does not suppress an ordinary return prompt", async () => {
    visit("?view=unrecognized-view");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeTruthy());
  });

  it("dismisses a visible return prompt when an explicit request arrives", async () => {
    visit("");
    await screen.findByRole("dialog");
    const consume = () => window.history.replaceState(null, "", "/en/app");
    window.addEventListener(BTY_SHELL_DESTINATION_EVENT, consume);
    try {
      await act(async () => {
        window.history.replaceState(null, "", `/en/app?announcement=${DRAFT}&announcementRole=recipient`);
        window.dispatchEvent(new Event(BTY_SHELL_DESTINATION_EVENT));
      });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(window.location.search).toBe("");
      expect(push).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(BTY_SHELL_DESTINATION_EVENT, consume);
    }
  });

  it("signals an already mounted Learn tab only after writing Today, preserving history state", async () => {
    visit("?tab=learn");
    window.history.replaceState({ btyTestState: "preserved" }, "", window.location.href);
    const received: string[] = [];
    const receive = () => { received.push(window.location.pathname + window.location.search); };
    window.addEventListener(BTY_SHELL_DESTINATION_EVENT, receive);
    try {
      fireEvent.click(await screen.findByRole("button", { name: "Open Today" }));
      await waitFor(() => expect(received).toEqual(["/en/app?tab=today"]));
      expect(window.history.state).toEqual({ btyTestState: "preserved" });
      expect(push).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(BTY_SHELL_DESTINATION_EVENT, receive);
    }
  });

  it.each(["en", "ko"] as const)("%s: returning from a separate legacy page mounts the current app", async (locale) => {
    const dispatch = vi.spyOn(window, "dispatchEvent");
    visit("", `/${locale}/train/day/1`);
    fireEvent.click(await screen.findByRole("button", {
      name: getMessages(locale).uxPhase1Stub.comebackResumeJourneyCta,
    }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/${locale}/app?tab=today`));
    expect(push).toHaveBeenCalledTimes(1);
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: BTY_SHELL_DESTINATION_EVENT }));
    expect(fetch).not.toHaveBeenCalled();
  });
});
