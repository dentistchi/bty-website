import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ admin: {}, getAdmin: vi.fn(), sync: vi.fn(), dispatch: vi.fn() }));
vi.mock("@/lib/supabase-admin", () => ({ getSupabaseAdmin: mocks.getAdmin }));
vi.mock("@/lib/bty/microsoft/directoryAuthority.server", () => ({ syncMicrosoftDirectoryAuthority: mocks.sync }));
vi.mock("@/lib/bty/push/pushDispatcher.server", () => ({ dispatchPushNotifications: mocks.dispatch }));
import { runScheduledTasks } from "./pushScheduledTasks.server";
beforeEach(() => {
  vi.clearAllMocks(); mocks.getAdmin.mockReturnValue(mocks.admin);
  mocks.sync.mockResolvedValue({ ok: true }); mocks.dispatch.mockResolvedValue({ claimed: 0 });
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
function context() {
  const work: Promise<unknown>[] = [];
  return { work, waitUntil: (promise: Promise<unknown>) => { work.push(promise); } };
}
describe("separate scheduled duties", () => {
  it("does not touch subscriptions or directory data when push is disabled", () => {
    const ctx = context(); runScheduledTasks("* * * * *", { BTY_PUSH_ENABLED: "false" }, ctx);
    expect(mocks.getAdmin).not.toHaveBeenCalled(); expect(ctx.work).toHaveLength(0);
  });
  it("runs push delivery each minute without querying Microsoft", async () => {
    const ctx = context(); const env = { BTY_PUSH_ENABLED: "true" };
    runScheduledTasks("* * * * *", env, ctx); await Promise.all(ctx.work);
    expect(mocks.dispatch).toHaveBeenCalledWith(mocks.admin, { env });
    expect(mocks.sync).not.toHaveBeenCalled();
  });
  it("still synchronizes the directory once hourly without a second push dispatch", async () => {
    const ctx = context(); runScheduledTasks("0 * * * *", { BTY_PUSH_ENABLED: "true" }, ctx);
    await Promise.all(ctx.work);
    expect(mocks.sync).toHaveBeenCalledOnce(); expect(mocks.dispatch).not.toHaveBeenCalled();
  });
  it("does not manufacture work for an unknown cron", () => {
    const ctx = context(); runScheduledTasks("unknown", {}, ctx);
    expect(mocks.getAdmin).not.toHaveBeenCalled(); expect(ctx.work).toHaveLength(0);
  });
  it("a rejected dispatch is contained without logging provider details", async () => {
    mocks.dispatch.mockRejectedValue(new Error("PRIVATE_PROVIDER_DETAIL"));
    const ctx = context(); runScheduledTasks("* * * * *", { BTY_PUSH_ENABLED: "true" }, ctx);
    await Promise.all(ctx.work);
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("PRIVATE_PROVIDER_DETAIL");
  });
});
