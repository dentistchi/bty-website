import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const auth = vi.hoisted(() => ({
  requireUser: vi.fn(),
  unauthenticated: vi.fn(),
  copyCookiesAndDebug: vi.fn(),
  getSupabaseAdmin: vi.fn(),
  getPushConfiguration: vi.fn(),
}));
vi.mock("@/lib/supabase/route-client", () => auth);
vi.mock("@/lib/supabase-admin", () => ({ getSupabaseAdmin: auth.getSupabaseAdmin }));
vi.mock("@/lib/bty/push/pushConfig.server", () => ({ getPushConfiguration: auth.getPushConfiguration }));

const owner = "session-owner";
const now = "2026-12-16T20:00:00.000Z";
const reminder = "2026-12-17T20:00:00.000Z";
const request = (search = "?summary=1") => new NextRequest(`https://bty.example/api/bty/action-capture/mine${search}`);

function read(result: { data?: unknown; count?: number | null; error?: unknown }) {
  return {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    not: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    gt: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue(result),
    then: (resolve: (value: typeof result) => unknown) => Promise.resolve(result).then(resolve),
  };
}

function reads(...queries: ReturnType<typeof read>[]) {
  const from = vi.fn();
  for (const query of queries) from.mockReturnValueOnce(query);
  auth.getSupabaseAdmin.mockReturnValue({ from });
  return from;
}

function expectActiveScope(query: ReturnType<typeof read>) {
  expect(query.eq.mock.calls).toEqual([["user_id", owner], ["status", "captured"]]);
  expect(query.not.mock.calls).toEqual([["saved_at", "is", null]]);
  expect(query.is.mock.calls).toEqual([["saved_removed_at", null]]);
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  auth.requireUser.mockResolvedValue({ user: { id: owner }, base: new NextResponse() });
  auth.copyCookiesAndDebug.mockImplementation((_base: NextResponse, out: NextResponse) => {
    out.headers.set("Cache-Control", "no-store");
  });
  auth.getPushConfiguration.mockReturnValue({ nativeConfigured: false, webConfigured: false });
});
afterEach(() => vi.useRealTimers());

describe("Saved overview", () => {
  it("reads an exact count of the session owner's active saves through HEAD with push disabled", async () => {
    const countQuery = read({ count: 5 });
    const from = reads(countQuery);
    const response = await GET(request("?summary=1&user_id=someone-else"));
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok: true, count: 5, nextReminderAt: null });
    expect(from.mock.calls).toEqual([["bty_action_captures"]]);
    expect(countQuery.select.mock.calls).toEqual([["id", { count: "exact", head: true }]]);
    expectActiveScope(countQuery);
  });

  it("returns the earliest future reminder for the owner's active saves when opted in", async () => {
    auth.getPushConfiguration.mockReturnValue({ nativeConfigured: true, webConfigured: false });
    const countQuery = read({ count: 5 });
    const preferenceQuery = read({ data: { enabled: true, saved: true } });
    const nextQuery = read({ data: { saved_reminder_at: reminder } });
    const from = reads(countQuery, preferenceQuery, nextQuery);
    const response = await GET(request());
    expect(await response.json()).toEqual({ ok: true, count: 5, nextReminderAt: reminder });
    expect(from.mock.calls).toEqual([["bty_action_captures"], ["bty_push_preferences"], ["bty_action_captures"]]);
    expect(preferenceQuery.select.mock.calls).toEqual([["enabled, saved"]]);
    expect(preferenceQuery.eq.mock.calls).toEqual([["user_id", owner]]);
    expect(nextQuery.select.mock.calls[0][0]).toBe("saved_reminder_at");
    expectActiveScope(nextQuery);
    expect(nextQuery.gt.mock.calls).toEqual([["saved_reminder_at", now]]);
    expect(nextQuery.order.mock.calls).toEqual([["saved_reminder_at", { ascending: true }]]);
    expect(nextQuery.limit.mock.calls).toEqual([[1]]);
  });

  it.each([
    null,
    { enabled: false, saved: true },
    { enabled: true, saved: false },
  ])("omits push timing when Saved delivery preferences are %j", async (prefs) => {
    auth.getPushConfiguration.mockReturnValue({ nativeConfigured: false, webConfigured: true });
    const from = reads(read({ count: 1 }), read({ data: prefs }));
    const response = await GET(request());
    expect(await response.json()).toEqual({ ok: true, count: 1, nextReminderAt: null });
    expect(from.mock.calls).toEqual([["bty_action_captures"], ["bty_push_preferences"]]);
  });

  it("does not treat an unavailable count as empty", async () => {
    reads(read({ count: null, error: { message: "unavailable" } }));
    const response = await GET(request());
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ ok: false, error: "SERVER_ERROR" });
  });

  it("uses the same authentication gate for the overview", async () => {
    auth.requireUser.mockResolvedValue({ user: null, base: new NextResponse() });
    auth.unauthenticated.mockReturnValue(NextResponse.json({ ok: false }, { status: 401 }));
    expect((await GET(request())).status).toBe(401);
    expect(auth.getSupabaseAdmin).not.toHaveBeenCalled();
  });

  it("keeps the existing full-list response on the original URL", async () => {
    const query = read({ data: [{
      id: "saved-1", source_type: "teams_message", external_key: "teams:1", preview_text: "Saved context",
      source_url: null, source_metadata: {}, status: "captured", captured_at: now, triage_choice: null, triaged_at: null,
    }] });
    reads(query);
    const response = await GET(request(""));
    expect(await response.json()).toEqual({ ok: true, items: [{
      id: "saved-1", sourceType: "teams_message", externalKey: "teams:1", previewText: "Saved context",
      sourceUrl: null, sourceMetadata: {}, status: "captured", capturedAt: now, triageChoice: null, triagedAt: null,
    }] });
    expectActiveScope(query);
    expect(auth.getPushConfiguration).not.toHaveBeenCalled();
  });
});
