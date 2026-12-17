/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import SavedReminderControl from "./SavedReminderControl";

const captureId = "12345678-1234-4123-8123-123456789abc";
const tomorrow = "2026-12-16T12:00:00.000Z";
let notificationsEnabled: boolean;
let posts: Array<{ remindAt: string | null }>;
let saveFailed: boolean;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
  notificationsEnabled = true;saveFailed = false;posts = [];
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, options?: RequestInit) => {
    if (String(url) === "/api/bty/push/settings") return Response.json({
      ok: true, preferences: { enabled: notificationsEnabled, saved: true }, currentDeviceRegistered: notificationsEnabled,
    });
    if (options?.method === "POST") {
      const body = JSON.parse(options.body as string);posts.push(body);
      return Response.json(saveFailed ? { ok: false } : { ok: true, remindAt: body.remindAt }, { status: saveFailed ? 503 : 200 });
    }
    return Response.json({ ok: true, captureId, remindAt: tomorrow });
  }));
});
afterEach(() => { cleanup();vi.unstubAllGlobals();vi.useRealTimers(); });

async function open() {
  render(<SavedReminderControl captureId={captureId} locale="en"/>);
  fireEvent.click(screen.getByRole("button", { name: "Remind me" }));
  await screen.findByTestId("saved-reminder-time");
}

describe("saved reminder controls", () => {
  it("does no per-item loading until opened, then shows a local reminder time without sending a reminder", async () => {
    render(<SavedReminderControl captureId={captureId} locale="en"/>);
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Remind me" }));
    expect((await screen.findByTestId("saved-reminder-time")).textContent).toContain("Reminder set for");
    expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url))).toEqual([
      `/api/bty/push/saved/${captureId}/reminder`, "/api/bty/push/settings",
    ]);
    expect(posts).toEqual([]);
  });

  it("schedules one hour in the future and calls only the owner-bound reminder endpoint", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "In 1 hour" }));
    await screen.findByText("Reminder scheduled.");
    expect(posts).toEqual([{ remindAt: "2026-12-15T13:00:00.000Z" }]);
    const post = vi.mocked(fetch).mock.calls.find(([,options]) => options?.method === "POST")!;
    expect(post[0]).toBe(`/api/bty/push/saved/${captureId}/reminder`);
    expect(post[1]?.credentials).toBe("include");
  });

  it("uses tomorrow at 9 in the user's local timezone", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Tomorrow at 9 AM" }));
    await screen.findByText("Reminder scheduled.");
    const expected = new Date();expected.setDate(expected.getDate() + 1);expected.setHours(9,0,0,0);
    expect(posts).toEqual([{ remindAt: expected.toISOString() }]);
  });

  it("explains disabled notifications while keeping a future reminder editable", async () => {
    notificationsEnabled = false;
    await open();
    expect(screen.getByTestId("saved-reminder-enable").textContent).toBe("Enable BTY notifications in Me to receive reminders.");
    expect(posts).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "In 1 hour" }));
    await screen.findByText("Reminder scheduled.");
    expect(screen.queryByText(/delivered|notification sent/i)).toBeNull();
  });

  it("retains a failed custom time and lets the user submit it again", async () => {
    saveFailed = true;await open();
    const input = screen.getByLabelText("Choose date and time") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "2026-12-17T14:30" } });
    fireEvent.click(screen.getByRole("button", { name: "Save reminder" }));
    await screen.findByRole("alert");
    expect(input.value).toBe("2026-12-17T14:30");
    saveFailed = false;
    fireEvent.click(screen.getByRole("button", { name: "Save reminder" }));
    await screen.findByText("Reminder scheduled.");
    expect(posts).toEqual(Array(2).fill({ remindAt: new Date("2026-12-17T14:30").toISOString() }));
  });

  it("rejects past custom choices before sending and cancels explicitly through null", async () => {
    // datetime-local supplies a wall time. Freeze noon in the same local timezone.
    vi.setSystemTime(new Date("2026-12-15T12:00:00"));
    await open();
    fireEvent.change(screen.getByLabelText("Choose date and time"), { target: { value: "2026-12-15T10:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Save reminder" }));
    await screen.findByRole("alert");
    expect(posts).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Cancel reminder" }));
    await screen.findByText("Reminder cancelled.");
    expect(posts).toEqual([{ remindAt: null }]);
    expect(screen.queryByRole("button", { name: "Cancel reminder" })).toBeNull();
  });

  it("keeps all mutation controls disabled while the schedule request is pending", async () => {
    await open();
    let finish!: (response: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    fireEvent.click(screen.getByRole("button", { name: "In 1 hour" }));
    await waitFor(() => expect((screen.getByRole("button", { name: "Tomorrow at 9 AM" }) as HTMLButtonElement).disabled).toBe(true));
    expect((screen.getByRole("button", { name: "Cancel reminder" }) as HTMLButtonElement).disabled).toBe(true);
    finish(Response.json({ ok: true, remindAt: tomorrow }));
    await screen.findByText("Reminder scheduled.");
  });
});
