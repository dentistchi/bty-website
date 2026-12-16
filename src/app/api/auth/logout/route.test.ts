import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const m = vi.hoisted(() => ({ getUser: vi.fn(), signOut: vi.fn(), admin: {}, revoke: vi.fn() }));
vi.mock("@/lib/supabase-server", () => ({ getSupabaseServer: async () => ({ auth: { getUser: m.getUser, signOut: m.signOut } }) }));
vi.mock("@/lib/supabase-admin", () => ({ getSupabaseAdmin: () => m.admin }));
vi.mock("@/lib/bty/push/pushBinding.server", () => ({ revokeCurrentPushBinding: m.revoke }));
import { GET, POST } from "./route";
beforeEach(() => {
  vi.clearAllMocks(); m.getUser.mockResolvedValue({ data: { user: { id: "current-user" } }, error: null });
  m.signOut.mockResolvedValue({ error: null }); m.revoke.mockResolvedValue(true);
});
function request(method = "POST", cookie = true, query = "") {
  return new NextRequest(`https://arena.btydaily.com/api/auth/logout${query}`, {
    method, headers: cookie ? { cookie: "bty_push_binding=11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222" } : {},
  });
}
describe("logout also ends the current installation's push binding", () => {
  it("revokes the verified account binding before ending the auth session", async () => {
    const req = request(); const res = await POST(req);
    expect(res.status).toBe(200);
    expect(m.revoke).toHaveBeenCalledWith(req, "current-user", m.admin);
    expect(m.revoke.mock.invocationCallOrder[0]).toBeLessThan(m.signOut.mock.invocationCallOrder[0]);
    expect(res.cookies.get("bty_push_binding")?.value).toBe("");
  });
  it("does not claim logout or erase the binding cookie if server revocation fails", async () => {
    m.revoke.mockResolvedValue(false); const res = await POST(request());
    expect(res.status).toBe(503); expect(m.signOut).not.toHaveBeenCalled();
    expect(res.headers.get("clear-site-data")).toBeNull(); expect(res.cookies.get("bty_push_binding")).toBeUndefined();
  });
  it("preserves normal logout for a device that never registered push", async () => {
    expect((await POST(request("POST", false))).status).toBe(200);
    expect(m.revoke).not.toHaveBeenCalled(); expect(m.getUser).not.toHaveBeenCalled(); expect(m.signOut).toHaveBeenCalledOnce();
  });
  it("does not turn an unknown auth state into a successful unbind", async () => {
    m.getUser.mockResolvedValue({ data: { user: null }, error: { name: "AuthRetryableFetchError" } });
    expect((await POST(request())).status).toBe(503); expect(m.signOut).not.toHaveBeenCalled();
  });
  it("legacy sign-out links use the same revoke path and a local locale-preserving destination", async () => {
    const res = await GET(request("GET", true, "?locale=ko&next=https://attacker.test"));
    expect(res.status).toBe(303); const target = new URL(res.headers.get("location")!);
    expect(target.origin).toBe("https://arena.btydaily.com"); expect(target.pathname).toBe("/ko/bty/login");
    expect(target.searchParams.get("next")).toBe("/ko/app?tab=me"); expect(target.searchParams.get("switch")).toBe("1");
    expect(m.revoke).toHaveBeenCalledOnce();
  });
});
