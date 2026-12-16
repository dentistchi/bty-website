import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "./route";

const {
  verifyBotFrameworkToken, getSupabaseAdmin, resolveBtyUserFromMicrosoftIdentity,
  ensureActionCapture, trackAnnouncement, handleTrainingCardAction, scheduleTrackChatGuidance, rememberTenantRoute,
} = vi.hoisted(() => ({
  verifyBotFrameworkToken: vi.fn(), getSupabaseAdmin: vi.fn(), resolveBtyUserFromMicrosoftIdentity: vi.fn(),
  ensureActionCapture: vi.fn(), trackAnnouncement: vi.fn(), handleTrainingCardAction: vi.fn(),
  scheduleTrackChatGuidance: vi.fn(), rememberTenantRoute: vi.fn(),
}));
vi.mock("@/lib/bty/teams/botTokenVerifier.server", () => ({ verifyBotFrameworkToken }));
vi.mock("@/lib/supabase-admin", () => ({ getSupabaseAdmin }));
vi.mock("@/lib/bty/identity-link/microsoftIdentityLink.server", () => ({ resolveBtyUserFromMicrosoftIdentity }));
vi.mock("@/lib/bty/action-capture/ensureActionCapture.server", () => ({ ensureActionCapture }));
vi.mock("@/lib/bty/announcement/trackAnnouncement.server", () => ({ trackAnnouncement }));
vi.mock("@/lib/bty/announcement/trackNotifications.server", () => ({ scheduleTrackNotifications: vi.fn() }));
vi.mock("@/lib/bty/teams/actionReceipt.server", () => ({ scheduleActionReceipt: vi.fn() }));
vi.mock("@/lib/bty/foundry/teams/teamsTrainingBot.server", () => ({ handleTrainingCardAction }));
vi.mock("@/lib/bty/teams/tenantRoute.server", () => ({ rememberTenantRoute }));
vi.mock("@/lib/bty/teams/trackChatGuidance.server", () => ({ scheduleTrackChatGuidance }));

const tenantId = "11111111-1111-1111-1111-111111111111";
const serviceUrl = "https://smba.trafficmanager.net/amer/";
const message = {
  type: "message", channelId: "msteams", text: "yes", locale: "en-US", serviceUrl,
  channelData: { tenant: { id: tenantId } },
  from: { id: "29:person", aadObjectId: "22222222-2222-2222-2222-222222222222", role: "user" },
  conversation: { id: "personal-bty-chat", conversationType: "personal" },
};

function request(activity: unknown) {
  return new NextRequest("https://arena.btydaily.com/api/bty/teams/invoke", {
    method: "POST", headers: { authorization: "Bearer verified-fixture", "content-type": "application/json" },
    body: JSON.stringify(activity),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("TEAMS_BOT_TENANT_ID", tenantId);
  verifyBotFrameworkToken.mockResolvedValue({ ok: true, payload: { serviceurl: serviceUrl } });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function expectNoEvidenceAccess() {
  expect(getSupabaseAdmin).not.toHaveBeenCalled();
  expect(rememberTenantRoute).not.toHaveBeenCalled();
  expect(resolveBtyUserFromMicrosoftIdentity).not.toHaveBeenCalled();
  expect(ensureActionCapture).not.toHaveBeenCalled();
  expect(trackAnnouncement).not.toHaveBeenCalled();
  expect(handleTrainingCardAction).not.toHaveBeenCalled();
}

describe("incoming Teams personal chat text", () => {
  it.each(["en-US", "ko-KR"])("%s reply opens guidance without recording a guessed Track response", async locale => {
    const response = await POST(request({ ...message, locale }));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
    expect(scheduleTrackChatGuidance).toHaveBeenCalledOnce();
    expect(scheduleTrackChatGuidance).toHaveBeenCalledWith({
      serviceUrl, conversationId: "personal-bty-chat", locale: locale === "ko-KR" ? "ko" : "en",
    });
    expectNoEvidenceAccess();
  });

  it.each([
    { channelData: { tenant: { id: "33333333-3333-3333-3333-333333333333" } } },
    { from: { id: "29:person" } },
    { conversation: { id: "group-chat", conversationType: "groupChat" } },
    { conversation: { id: "channel-thread", conversationType: "channel" } },
    { from: { id: "28:bot", aadObjectId: message.from.aadObjectId, role: "bot" } },
    { text: " " },
    { value: { unrelated: "card-data" } },
    { serviceUrl: "https://smba.trafficmanager.net/emea/" },
    { serviceUrl: "http://smba.trafficmanager.net/amer/" },
    { serviceUrl: undefined },
  ])("acknowledges refused message traffic without sending guidance or touching records %j", async override => {
    const response = await POST(request({ ...message, ...override }));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
    expect(scheduleTrackChatGuidance).not.toHaveBeenCalled();
    expectNoEvidenceAccess();
  });

  it("verifies the Bot Framework token before reading a message body", async () => {
    verifyBotFrameworkToken.mockResolvedValue({ ok: false, reason: "invalid" });
    const incoming = request(message);
    const read = vi.spyOn(incoming, "json");
    const response = await POST(incoming);
    expect(response.status).toBe(401);
    expect(read).not.toHaveBeenCalled();
    expect(scheduleTrackChatGuidance).not.toHaveBeenCalled();
    expectNoEvidenceAccess();
  });
});
