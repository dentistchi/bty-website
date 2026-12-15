import { beforeEach, describe, expect, it, vi } from "vitest";
import { trackAnnouncement } from "./trackAnnouncement.server";
import { listMyAnnouncements } from "./announcementService.server";

const { identity, config, token, probe, dismissals, threadMeta, receipts } = vi.hoisted(() => ({
  identity: vi.fn(), config: vi.fn(), token: vi.fn(), probe: vi.fn(),
  dismissals: vi.fn(), threadMeta: vi.fn(), receipts: vi.fn(),
}));
vi.mock("@/lib/bty/identity-link/microsoftIdentityLink.server", () => ({ resolveBtyUserFromMicrosoftIdentity: identity }));
vi.mock("@/lib/bty/microsoft/graphDirectory.server", () => ({ graphConfigFromEnv: config, getGraphAppToken: token, probeRecipientEligibility: probe }));
vi.mock("./recipientDisplayName.server", () => ({ resolveDisplayNames: async () => new Map() }));
vi.mock("@/lib/bty/daily/todayDismissal.server", () => ({ loadTodayDismissals: dismissals }));
vi.mock("./announcementThread.server", async original => ({
  ...await original<typeof import("./announcementThread.server")>(),
  loadThreadMeta: threadMeta, loadReadReceipts: receipts,
}));

const tid = "11111111-1111-1111-1111-111111111111";
const oid = "22222222-2222-2222-2222-222222222222";
const input = {
  ownerUserId: "owner", actorAadObjectId: oid,
  capture: { provider: "teams" as const, tenant_id: tid, conversation_id: "chat", message_id: "message", preview_text: "personal preview" },
  hostFramingRaw: "Please prepare this", pickedRaw: oid, trackingMode: "response" as const,
  sharedSourceText: "The selected message, deliberately shared in BTY.\nIts full content.",
};
beforeEach(() => {
  vi.clearAllMocks();
  identity.mockResolvedValue({ status: "NOT_LINKED" });
  config.mockReturnValue({ tenantId: tid }); token.mockResolvedValue("fixture-token");
  probe.mockResolvedValue({ ok: true, eligible: true });
  dismissals.mockResolvedValue(new Map()); threadMeta.mockResolvedValue(new Map()); receipts.mockResolvedValue(new Set());
});

describe("new Track content is frozen by the canonical transaction", () => {
  it("uses v3, not a later unguarded content update, for an explicitly shared snapshot", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [{ announcement_id: "announcement", resolved_count: 1, already_existed: false }], error: null });
    const result = await trackAnnouncement({ rpc } as never, input);
    expect(result.ok).toBe(true);
    expect(rpc).toHaveBeenCalledOnce();
    expect(rpc).toHaveBeenCalledWith("bty_track_announcement_v3", expect.objectContaining({
      p_shared_source_text: input.sharedSourceText, p_preverified_unlinked_oids: [],
    }));
    expect(rpc.mock.calls[0]![1].p_source).not.toHaveProperty("shared_source_text");
  });
  it("keeps source content separate from directory proof on the first-sign-in retry", async () => {
    const rpc = vi.fn().mockResolvedValueOnce({ data: null, error: { message: "invalid_recipients" } })
      .mockResolvedValueOnce({ data: [{ announcement_id: "a", resolved_count: 1, already_existed: false }], error: null });
    expect((await trackAnnouncement({ rpc } as never, input)).ok).toBe(true);
    expect(rpc.mock.calls.map(call => call[0])).toEqual(["bty_track_announcement_v3", "bty_track_announcement_v3"]);
    expect(rpc.mock.calls[1]![1]).toMatchObject({ p_shared_source_text: input.sharedSourceText, p_preverified_unlinked_oids: [oid] });
  });
  it("refuses oversized snapshots before any RPC", async () => {
    const rpc = vi.fn();
    expect(await trackAnnouncement({ rpc } as never, { ...input, sharedSourceText: "x".repeat(16001) }))
      .toEqual({ ok: false, reason: "invalid_shared_content" });
    expect(rpc).not.toHaveBeenCalled();
  });
  it("leaves old callers on the existing v1 writer", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [{ announcement_id: "a", resolved_count: 1, already_existed: true }], error: null });
    const { sharedSourceText: _omitted, ...legacy } = input;
    await trackAnnouncement({ rpc } as never, legacy);
    expect(rpc.mock.calls[0]![0]).toBe("bty_track_announcement_v1");
    expect(rpc.mock.calls[0]![1]).not.toHaveProperty("p_shared_source_text");
  });
});

function reader(row: Record<string, unknown>) {
  const seen: string[] = [];
  return { seen, client: { from: () => {
    const q = { select: (s: string) => (seen.push(s), q), eq: () => q, in: () => q, order: () => q,
      returns: async () => ({ data: [row], error: null }) };
    return q;
  } } as never };
}
const answered = {
  id: "recipient", announcement_id: "announcement", response: "ACKNOWLEDGED", responded_at: "first",
  opened_at: "opened", response_submitted_at: "first", response_text: "Yes, I will prepare it.",
  bty_tracked_announcements: { id: "announcement", host_framing: "Please prepare", shared_source_text: "Explicitly shared selected message",
    status: "active", tracking_mode: "response", owner_user_id: "owner", bty_action_captures: { source_url: "https://teams.microsoft.com/l/message/x/1" } },
};
describe("recipient content and continuing conversations", () => {
  it("reads explicit shared text and own first answer, without selecting personal capture bodies", async () => {
    const { client, seen } = reader(answered);
    const [item] = await listMyAnnouncements(client, "recipient-user");
    expect(item).toMatchObject({ sharedSourceText: "Explicitly shared selected message", responseText: "Yes, I will prepare it." });
    expect(seen.join(" ")).not.toMatch(/preview_text|source_metadata|external_key|tenant_id/);
  });
  it("keeps an active replied conversation in Today until its owner dismisses it", async () => {
    const { client } = reader(answered);
    expect(await listMyAnnouncements(client, "recipient-user")).toHaveLength(1);
    dismissals.mockResolvedValue(new Map([["recipient", 0]]));
    expect(await listMyAnnouncements(client, "recipient-user")).toHaveLength(0);
    expect(await listMyAnnouncements(client, "recipient-user", { scope: "past" })).toHaveLength(1);
    threadMeta.mockResolvedValue(new Map([["recipient", [{ messageId: "host-reply", recipientId: "recipient", authorRole: "HOST", createdAt: "later" }]]]));
    expect(await listMyAnnouncements(client, "recipient-user")).toHaveLength(1);
  });
  it("does not manufacture a shared snapshot for historical captures", async () => {
    const historical = { ...answered, bty_tracked_announcements: { ...answered.bty_tracked_announcements, shared_source_text: null } };
    const [item] = await listMyAnnouncements(reader(historical).client, "recipient-user");
    expect(item?.sharedSourceText).toBeNull();
  });
});
