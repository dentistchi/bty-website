import { describe, expect, it } from "vitest";
import { dismissTodayItem } from "./todayDismissal.server";
import { isTrackInScope, recipientActivityVersion } from "@/domain/daily/todayDismissal";

type Message = { id: string; recipient_id: string; author_role: "HOST" | "RECIPIENT" };
const USER = "recipient-user";
const ROW = "own-recipient-row";
const pending = {
  id: ROW, user_id: USER, response: null as string | null,
  opened_at: "opened" as string | null, acknowledged_at: null as string | null, response_submitted_at: null as string | null,
  bty_tracked_announcements: { owner_user_id: "host" as string | null, tracking_mode: "response" as string | null },
};

function fake(row = structuredClone(pending), messages: Message[] = [], reads: { reader_user_id: string; message_id: string }[] = []) {
  const calls: { table: string; op: string; values?: unknown; filters: [string, unknown][]; columns?: string }[] = [];
  const writes: { table: string; op: string; values: unknown; filters: [string, unknown][] }[] = [];
  const client = { from(table: string) {
    const call = { table, op: "select", filters: [] as [string, unknown][], values: undefined as unknown, columns: "" };
    calls.push(call);
    const execute = async () => {
      if (call.op !== "select") {
        writes.push({ table, op: call.op, values: call.values, filters: [...call.filters] });
        return { data: call.op === "update" ? [] : null, error: null };
      }
      const matches = (candidate: Record<string, unknown>) => call.filters.every(([key, value]) => Array.isArray(value) ? value.includes(candidate[key]) : candidate[key] === value);
      if (table === "bty_tracked_announcement_recipients") return { data: matches(row) ? row : null, error: null };
      if (table === "bty_announcement_thread_messages") return { data: messages.filter(m => matches(m)), error: null };
      if (table === "bty_announcement_thread_message_reads") return { data: reads.filter(r => matches(r)), error: null };
      throw new Error(`Unexpected read: ${table}`);
    };
    const q = {
      select(columns: string) { call.columns = columns; return q; },
      eq(key: string, value: unknown) { call.filters.push([key, value]); return q; },
      in(key: string, value: unknown[]) { call.filters.push([key, value]); return q; },
      update(values: unknown) { call.op = "update"; call.values = values; return q; },
      insert(values: unknown) { call.op = "insert"; call.values = values; return q; },
      maybeSingle: execute,
      returns: execute,
      then: (resolve: (value: Awaited<ReturnType<typeof execute>>) => unknown, reject: (reason: unknown) => unknown) => execute().then(resolve, reject),
    };
    return q;
  } };
  return { client: client as never, calls, writes, row, messages };
}
const params = { userId: USER, itemKind: "track_recipient", itemId: ROW };

describe("modern response conversation dismissal authority", () => {
  it("accepts canonical first response with no legacy response and records only caller's dismissal", async () => {
    const db = fake({ ...pending, response_submitted_at: "answered" }, [{ id: "initial-answer", recipient_id: ROW, author_role: "RECIPIENT" }]);
    const result = await dismissTodayItem(db.client, params);
    expect(result).toMatchObject({ ok: true, activityVersion: 0 });
    expect(db.calls[0]?.filters).toEqual([["id", ROW], ["user_id", USER]]);
    expect(db.calls[0]?.columns).toContain("response_submitted_at");
    expect(db.calls[0]?.columns).toContain("tracking_mode");
    expect(db.writes.every(write => write.table === "bty_today_dismissals")).toBe(true);
    expect(db.writes.find(write => write.op === "insert")?.values).toMatchObject({ user_id: USER, item_kind: "track_recipient", item_id: ROW, dismissed_activity_version: 0 });
  });
  it("rejects pending response despite rollback shadow and acknowledgment evidence", async () => {
    const db = fake({ ...pending, response: "ACKNOWLEDGED", acknowledged_at: "ack" });
    expect(await dismissTodayItem(db.client, params)).toEqual({ ok: false, reason: "not_removable" });
    expect(db.writes).toEqual([]);
  });
  it.each([null, "written-response"])("acknowledgment mode cannot be dismissed without actual acknowledgment (%s)", async responseSubmitted => {
    const db = fake({ ...pending, response: "ACKNOWLEDGED", response_submitted_at: responseSubmitted, bty_tracked_announcements: { ...pending.bty_tracked_announcements, tracking_mode: "acknowledgment" } });
    expect(await dismissTodayItem(db.client, params)).toEqual({ ok: false, reason: "not_removable" });
    expect(db.writes).toEqual([]);
  });
  it("actual acknowledgment is removable independently of the old response column", async () => {
    const db = fake({ ...pending, acknowledged_at: "ack", bty_tracked_announcements: { ...pending.bty_tracked_announcements, tracking_mode: "acknowledgment" } });
    expect(await dismissTodayItem(db.client, params)).toMatchObject({ ok: true });
  });
  it("refuses an unread Host reply even after canonical completion; somebody else's receipt cannot settle it", async () => {
    const db = fake({ ...pending, response_submitted_at: "answered" }, [{ id: "host-reply", recipient_id: ROW, author_role: "HOST" }], [{ reader_user_id: "other-person", message_id: "host-reply" }]);
    expect(await dismissTodayItem(db.client, params)).toEqual({ ok: false, reason: "not_removable" });
    expect(db.writes).toEqual([]);
    const receipts = db.calls.find(call => call.table === "bty_announcement_thread_message_reads");
    expect(receipts?.filters).toContainEqual(["reader_user_id", USER]);
  });
  it("records the count of read Host messages and a later Host reply resurfaces the conversation", async () => {
    const messages: Message[] = [{ id: "host-read", recipient_id: ROW, author_role: "HOST" }, { id: "my-answer", recipient_id: ROW, author_role: "RECIPIENT" }];
    const db = fake({ ...pending, response_submitted_at: "answered" }, messages, [{ reader_user_id: USER, message_id: "host-read" }]);
    const result = await dismissTodayItem(db.client, params);
    expect(result).toMatchObject({ ok: true, activityVersion: 1 });
    if (!result.ok) throw new Error("Expected dismissal");
    expect(isTrackInScope("today", { historical: false, dismissedActivityVersion: result.activityVersion, currentActivityVersion: 1 })).toBe(false);
    messages.push({ id: "new-host-reply", recipient_id: ROW, author_role: "HOST" });
    const version = recipientActivityVersion(messages.map(m => ({ authorRole: m.author_role })));
    expect(isTrackInScope("today", { historical: false, dismissedActivityVersion: result.activityVersion, currentActivityVersion: version })).toBe(true);
    expect(await dismissTodayItem(db.client, params)).toEqual({ ok: false, reason: "not_removable" });
  });
  it("cannot hide another person's recipient row", async () => {
    const db = fake({ ...pending, user_id: "different-person", response_submitted_at: "answered" });
    expect(await dismissTodayItem(db.client, params)).toEqual({ ok: false, reason: "not_found" });
    expect(db.writes).toEqual([]);
    expect(db.calls).toHaveLength(1);
  });
  it("preserves the legacy first-response contract and historical Host removal", async () => {
    const legacy = fake({ ...pending, response: "QUESTION", bty_tracked_announcements: { ...pending.bty_tracked_announcements, tracking_mode: null } });
    expect(await dismissTodayItem(legacy.client, params)).toMatchObject({ ok: true });
    const historical = fake({ ...pending, bty_tracked_announcements: { ...pending.bty_tracked_announcements, owner_user_id: null } });
    expect(await dismissTodayItem(historical.client, params)).toMatchObject({ ok: true });
  });
});
