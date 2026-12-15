import { beforeEach, describe, expect, it, vi } from "vitest";
import { dispatchPushNotifications } from "./pushDispatcher.server";
import type { PushDeliveryClaim } from "@/domain/push/pushTypes";
const { prepare, send } = vi.hoisted(() => ({ prepare: vi.fn(), send: vi.fn() }));
vi.mock("./pushProviders.server", () => ({ preparePushTransport: prepare }));
const env = { BTY_PUSH_ENABLED: "true", APNS_TEAM_ID: "TEAM123456", APNS_KEY_ID: "KEY1234567", APNS_PRIVATE_KEY: "-----BEGIN PRIVATE KEY-----\nfixture\n-----END PRIVATE KEY-----" };
const claim: PushDeliveryClaim = {
  delivery_id: "a0000000-0000-4000-8000-000000000001", event_id: "a0000000-0000-4000-8000-000000000002", subscription_id: "a0000000-0000-4000-8000-000000000003", binding_id: "a0000000-0000-4000-8000-000000000004", claim_token: "a0000000-0000-4000-8000-000000000005",
  transport: "apns", kind: "track_request", locale: "en", expires_at: "2030-01-01T00:00:00Z", apns_token: "ab".repeat(32), apns_environment: "sandbox", endpoint: null, p256dh: null, auth: null,
};
let rpc: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.resetAllMocks();
  prepare.mockResolvedValue({ send });
  send.mockResolvedValue({ outcome: "accepted" });
  rpc = vi.fn(async (name, args) => {
    if (name === "bty_claim_push_deliveries") return { data: [claim], error: null };
    if (name === "bty_begin_push_send") return { data: [{ ...claim, result: "sending" }], error: null };
    if (name === "bty_finish_push_delivery") return { data: [{ result: args.p_outcome }], error: null };
    throw new Error("unexpected_rpc");
  });
});
const admin = () => ({ rpc }) as never;

describe("durable push delivery boundaries", () => {
  it("does not claim anything when globally disabled or no provider is configured", async () => {
    expect(await dispatchPushNotifications(admin(), { env: { ...env, BTY_PUSH_ENABLED: "false" } })).toMatchObject({ claimed: 0 });
    expect(await dispatchPushNotifications(admin(), { env: { BTY_PUSH_ENABLED: "true" } })).toMatchObject({ claimed: 0 });
    expect(rpc).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
  });
  it("imports credentials before claiming and uses the freshly revalidated claim", async () => {
    const fresh = { ...claim, apns_token: "cd".repeat(32) };
    rpc.mockImplementation(async (name, args) => name === "bty_claim_push_deliveries" ? { data: [claim] } : name === "bty_begin_push_send" ? { data: [{ ...fresh, result: "sending" }] } : { data: [{ result: args.p_outcome }] });
    const result = await dispatchPushNotifications(admin(), { env });
    expect(result).toMatchObject({ claimed: 1, accepted: 1, unknown: 0 });
    expect(prepare.mock.invocationCallOrder[0]).toBeLessThan(rpc.mock.invocationCallOrder[0]);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ apns_token: fresh.apns_token }));
    expect(rpc.mock.calls.map(call => call[0])).toEqual(["bty_claim_push_deliveries", "bty_begin_push_send", "bty_finish_push_delivery"]);
  });
  it("does not claim or burn an attempt when credential preflight fails", async () => {
    prepare.mockResolvedValue(null);
    expect(await dispatchPushNotifications(admin(), { env })).toMatchObject({ claimed: 0, retry: 0 });
    expect(rpc).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
  it("restricts claims to ready transports when only Web Push is configured", async () => {
    // A canonical65-byte keyshape; cryptographic validation belongs to mocked preflight here.
    const publicBytes = new Uint8Array(65); publicBytes[0] = 4;
    const b64 = (await import("jose")).base64url;
    rpc.mockResolvedValueOnce({ data: [] });
    await dispatchPushNotifications(admin(), { env: { BTY_PUSH_ENABLED: "true", VAPID_PUBLIC_KEY: b64.encode(publicBytes), VAPID_PRIVATE_KEY: b64.encode(new Uint8Array(32).fill(1)), VAPID_SUBJECT: "mailto:push@example.test" } });
    expect(prepare).toHaveBeenCalledWith("webpush", expect.anything(), undefined);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0]).toEqual(["bty_claim_push_deliveries", { p_limit: 25, p_transports: ["webpush"] }]);
  });
  it.each(["cancelled", "stale"])("sends nothing after current-account revalidation returns%s", async result => {
    rpc.mockResolvedValueOnce({ data: [claim] }).mockResolvedValueOnce({ data: [{ result }] });
    expect(await dispatchPushNotifications(admin(), { env })).toMatchObject({ skipped: 1, accepted: 0 });
    expect(send).not.toHaveBeenCalled();
  });
  it.each(["unknown", "invalid_subscription", "permanent"] as const)("records%s once and makes no second provider attempt", async outcome => {
    send.mockResolvedValue({ outcome });
    const result = await dispatchPushNotifications(admin(), { env });
    expect(result[outcome === "invalid_subscription" ? "invalid" : outcome]).toBe(1);
    expect(send).toHaveBeenCalledOnce();
    expect(rpc.mock.calls.at(-1)![1]).toMatchObject({ p_outcome: outcome, p_retry_after_seconds: 0 });
  });
  it("treats a thrown post-boundary provider attempt as unknown", async () => {
    send.mockRejectedValue(new Error("sensitive details"));
    expect(await dispatchPushNotifications(admin(), { env })).toMatchObject({ unknown: 1 });
    expect(send).toHaveBeenCalledOnce();
    expect(rpc.mock.calls.at(-1)![1].p_outcome).toBe("unknown");
  });
  it("reports an unconfirmed provider acceptance as unknown rather than retrying the send", async () => {
    rpc.mockResolvedValueOnce({ data: [claim] }).mockResolvedValueOnce({ data: [{ ...claim, result: "sending" }] }).mockResolvedValueOnce({ data: null, error: { code: "unavailable" } });
    expect(await dispatchPushNotifications(admin(), { env })).toMatchObject({ accepted: 0, unknown: 1 });
    expect(send).toHaveBeenCalledOnce();
  });
  it("returns aggregate counts only and bounds the claim batch", async () => {
    const result = await dispatchPushNotifications(admin(), { env, limit: 1000 });
    expect(rpc.mock.calls[0]).toEqual(["bty_claim_push_deliveries", { p_limit: 50, p_transports: ["apns"] }]);
    expect(JSON.stringify(result)).not.toContain(claim.event_id);
    expect(JSON.stringify(result)).not.toContain(claim.apns_token);
  });
});
