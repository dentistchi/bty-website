/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadMessage, ThreadRole } from "@/domain/announcement/announcementThread";
import AnnouncementConversation from "./AnnouncementConversation";

const A = "aaaaaaaa-0000-4000-8000-000000000001";
const B = "bbbbbbbb-0000-4000-8000-000000000001";
const FIRST = "Yes, the equipment is ready.";
const AT = "2026-12-15T21:14:00Z";
type Thread = { role: ThreadRole; messages: ThreadMessage[] };
let threads: Record<string, Thread>;
let posted: { url: string; body: { body: string; clientMessageId: string } }[];
let failNext: boolean;
let acceptNext: (() => void) | null;
let holdNext: boolean;
const ok = (json: unknown) => ({ ok: true, json: async () => json }) as Response;

beforeEach(() => {
  threads = { [A]: { role: "RECIPIENT", messages: [] }, [B]: { role: "RECIPIENT", messages: [] } };
  posted = [];
  failNext = false;
  holdNext = false;
  acceptNext = null;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const id = /\/recipients\/([^/]+)\/thread$/.exec(String(url))?.[1] ?? "";
    const thread = threads[id];
    if (!thread) return { ok: false, status: 404 } as Response;
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      posted.push({ url: String(url), body });
      if (failNext) {
        failNext = false;
        return { ok: false, status: 500 } as Response;
      }
      if (holdNext) {
        holdNext = false;
        await new Promise<void>(resolve => { acceptNext = resolve; });
      }
      thread.messages.push({ id: `m${posted.length}`, authorRole: thread.role, authorDisplay: null, body: body.body, createdAt: AT });
      return ok({ ok: true });
    }
    return ok({ ok: true, role: thread.role, messages: [...thread.messages] });
  }));
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const props = { recipientId: A, locale: "en" as const, role: "RECIPIENT" as const, initialResponseText: FIRST, initialResponseAt: AT };
const send = (body: string) => {
  fireEvent.change(screen.getByTestId("track-reply-input"), { target: { value: body } });
  fireEvent.click(screen.getByTestId("track-reply-send"));
};

describe("response evidence followed by a private ongoing conversation", () => {
  it("keeps the initial response as evidence above real follow-up messages, without manufacturing a thread row", async () => {
    threads[A].messages = [{ id: "host-1", authorRole: "HOST", authorDisplay: "Dr. Chi", body: "Thank you. Is the instrument available too?", createdAt: AT }];
    render(<AnnouncementConversation {...props} />);
    const conversation = await screen.findByTestId("track-conversation");
    expect(screen.getByTestId("announcement-initial-response").textContent).toContain(FIRST);
    expect(within(conversation).getAllByTestId("track-message")).toHaveLength(1);
    expect(conversation.textContent).not.toContain(FIRST);
    expect(conversation.textContent).toContain("Is the instrument available too?");
    expect(posted).toEqual([]);
  });

  it("does not let the recipient's follow-up bypass the canonical first response", async () => {
    render(<AnnouncementConversation {...props} initialResponseAt={null} />);
    await screen.findByTestId("track-conversation");
    expect(screen.queryByTestId("announcement-initial-response")).toBeNull();
    expect(screen.getByTestId("announcement-response-pending").textContent).toContain("Submit your response above");
    expect(screen.queryByTestId("track-reply-input")).toBeNull();
    expect(posted).toEqual([]);
  });

  it("lets the host send a clarification before the initial response and still shows that response as pending", async () => {
    threads[A].role = "HOST";
    render(<AnnouncementConversation {...props} role="HOST" initialResponseAt={null} />);
    await screen.findByTestId("track-reply-input");
    send("Please include whether you need help.");
    await waitFor(() => expect(screen.getByTestId("track-conversation").textContent).toContain("Please include"));
    expect(screen.getByTestId("announcement-response-pending").textContent).toContain("No initial response");
    expect(posted[0]!.url).toContain(`/recipients/${A}/thread`);
  });

  it.each(["HOST", "RECIPIENT"] as const)("%s can retry a failed read while the stored initial response remains visible", async role => {
    threads[A].role = role;
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503 } as Response);
    render(<AnnouncementConversation {...props} role={role} />);
    await screen.findByTestId("track-conversation-error");
    expect(screen.getByTestId("announcement-initial-response").textContent).toContain(FIRST);
    expect(screen.queryAllByTestId("track-message")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByTestId("track-reply-input");
    expect(posted).toEqual([]);
  });

  it.each(["HOST", "RECIPIENT"] as const)("%s preserves failed words and retries the same nonce without showing an unsent message", async role => {
    threads[A].role = role;
    failNext = true;
    render(<AnnouncementConversation {...props} role={role} />);
    await screen.findByTestId("track-reply-input");
    send("The sterilizer also needs checking.");
    await screen.findByTestId("track-reply-error");
    expect((screen.getByTestId("track-reply-input") as HTMLTextAreaElement).value).toBe("The sterilizer also needs checking.");
    expect(screen.queryAllByTestId("track-message")).toHaveLength(0);
    expect(screen.getByTestId("announcement-initial-response").textContent).toContain(FIRST);
    fireEvent.click(screen.getByTestId("track-reply-send"));
    await waitFor(() => expect(screen.getByTestId("track-conversation").textContent).toContain("sterilizer"));
    expect(posted).toHaveLength(2);
    expect(posted[1]!.body.clientMessageId).toBe(posted[0]!.body.clientMessageId);
    expect(Object.keys(posted[0]!.body).sort()).toEqual(["body", "clientMessageId"]);
    expect(screen.getByTestId("announcement-initial-response").textContent).toContain(FIRST);
  });

  it("waits for server acceptance before displaying a follow-up", async () => {
    holdNext = true;
    render(<AnnouncementConversation {...props} />);
    await screen.findByTestId("track-reply-input");
    send("Still checking.");
    await waitFor(() => expect(acceptNext).not.toBeNull());
    expect(screen.queryAllByTestId("track-message")).toHaveLength(0);
    acceptNext!();
    await waitFor(() => expect(screen.getByTestId("track-conversation").textContent).toContain("Still checking."));
    expect(screen.getByTestId("announcement-initial-response").textContent).toContain(FIRST);
  });

  it("keeps two recipient conversations and drafts separate", async () => {
    threads[A].messages = [{ id: "a1", authorRole: "HOST", authorDisplay: null, body: "Only for A", createdAt: AT }];
    threads[B].messages = [{ id: "b1", authorRole: "HOST", authorDisplay: null, body: "Only for B", createdAt: AT }];
    const rendered = render(<AnnouncementConversation {...props} />);
    await screen.findByText("Only for A");
    fireEvent.change(screen.getByTestId("track-reply-input"), { target: { value: "A private draft" } });
    rendered.rerender(<AnnouncementConversation {...props} recipientId={B} initialResponseText="B's initial answer" />);
    await screen.findByText("Only for B");
    expect(screen.queryByText("Only for A")).toBeNull();
    expect((screen.getByTestId("track-reply-input") as HTMLTextAreaElement).value).toBe("");
    expect(screen.getByTestId("announcement-initial-response").textContent).not.toContain(FIRST);
    send("B's private reply");
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]!.url).toContain(`/recipients/${B}/thread`);
  });

  it("retains a fully readable conversation when the host is unavailable", async () => {
    threads[A].messages = [{ id: "a1", authorRole: "HOST", authorDisplay: null, body: "Previously sent", createdAt: AT }];
    render(<AnnouncementConversation {...props} readOnly />);
    await screen.findByText("Previously sent");
    expect(screen.getByTestId("announcement-initial-response").textContent).toContain(FIRST);
    expect(screen.queryByTestId("track-reply-input")).toBeNull();
  });
});
