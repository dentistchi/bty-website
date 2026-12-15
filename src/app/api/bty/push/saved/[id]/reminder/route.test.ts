import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { GET, POST } from "./route";

const { requireUser, getSupabaseAdmin, rpc } = vi.hoisted(() => ({ requireUser: vi.fn(), getSupabaseAdmin: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase/route-client", () => ({
  requireUser, unauthenticated: () => NextResponse.json({ ok: false }, { status: 401 }),
  copyCookiesAndDebug: (_base: unknown, response: NextResponse) => response.headers.set("Cache-Control", "no-store"),
}));
vi.mock("@/lib/supabase-admin", () => ({ getSupabaseAdmin }));
const id = "12345678-1234-4123-8123-123456789abc";
const future = "2026-12-16T12:00:00.000Z";
let row: { id: string; user_id: string; status: string; saved_at: string | null; saved_removed_at: string | null; saved_reminder_at: string | null };
let filters: Record<string, unknown>;
const select = vi.fn();

function request(remindAt?: unknown) {
  return new NextRequest(`https://arena.btydaily.com/api/bty/push/saved/${id}/reminder`, {
    method: remindAt === undefined ? "GET" : "POST",
    ...(remindAt === undefined ? {} : { body: JSON.stringify(remindAt), headers: { "content-type": "application/json" } }),
  });
}
const context = () => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
  requireUser.mockResolvedValue({ user: { id: "owner" }, base: NextResponse.json({}) });
  filters = {};
  row = { id, user_id: "owner", status: "captured", saved_at: "2026-12-15T10:00:00Z", saved_removed_at: null, saved_reminder_at: future };
  const query = {
    select: (columns: string) => { select(columns);return query; },
    eq: (key: string, value: unknown) => { filters[key] = value;return query; },
    is: (key: string, value: unknown) => { filters[key] = value;return query; },
    not: (key: string) => { filters[key] = "not-null";return query; },
    maybeSingle: async () => ({ data: Object.entries(filters).every(([key, value]) => value === "not-null" ? row[key as keyof typeof row] != null : row[key as keyof typeof row] === value)
      ? { id: row.id, saved_reminder_at: row.saved_reminder_at } : null, error: null }),
  };
  getSupabaseAdmin.mockReturnValue({ from: () => query, rpc });
  rpc.mockResolvedValue({ data: [{ result: "scheduled", remind_at: future }], error: null });
});
afterEach(() => vi.useRealTimers());

describe("owner-scoped saved reminder", () => {
  it("returns only the owner's active saved reminder and disables response caching", async () => {
    const response = await GET(request(), context());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, captureId: id, remindAt: future });
    expect(filters).toEqual({ id, user_id: "owner", status: "captured", saved_at: "not-null", saved_removed_at: null });
    expect(select).toHaveBeenCalledWith("id, saved_reminder_at");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it.each(["foreign", "removed", "never-saved", "completed"])("404s an unavailable %s capture without revealing its reminder", async kind => {
    if (kind === "foreign") row.user_id = "someone-else";
    if (kind === "removed") row.saved_removed_at = "2026-12-15T11:00:00Z";
    if (kind === "never-saved") row.saved_at = null;
    if (kind === "completed") row.status = "promoted";
    const response = await GET(request(), context());
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ ok: false, error: "not_found" });
  });

  it("schedules by the server session actor and capture ID, ignoring forged ownership", async () => {
    const response = await POST(request({ remindAt: future, user_id: "foreign", capture_id: "foreign" }), context());
    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("bty_schedule_saved_push_reminder", { p_actor_user_id: "owner", p_capture_id: id, p_remind_at: future });
    expect(await response.json()).toEqual({ ok: true, remindAt: future });
  });

  it("cancels through the same owner-bound writer", async () => {
    rpc.mockResolvedValue({ data: [{ result: "cancelled", remind_at: null }], error: null });
    expect((await POST(request({ remindAt: null }), context())).status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("bty_schedule_saved_push_reminder", { p_actor_user_id: "owner", p_capture_id: id, p_remind_at: null });
  });

  it.each(["2026-12-15T12:00:00.000Z", "2026-12-15T11:59:59Z", "2027-12-16T12:00:00Z", "2027-02-30T12:00:00Z", "2026-12-16T12:00", "bad", 42, undefined])("rejects past, malformed or excessive reminder time %s before a write", async remindAt => {
    const response = await POST(request({ remindAt }), context());
    expect(response.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each(["not_found", "invalid_time"])("honors database %s when ownership or time changes concurrently", async result => {
    rpc.mockResolvedValue({ data: [{ result }], error: null });
    expect((await POST(request({ remindAt: future }), context())).status).toBe(result === "not_found" ? 404 : 400);
  });

  it.each([GET, POST])("refuses unauthenticated access before touching the database", async handler => {
    requireUser.mockResolvedValue({ user: null, base: NextResponse.json({}) });
    expect((await handler(request({ remindAt: future }), context())).status).toBe(401);
    expect(getSupabaseAdmin).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });
});
