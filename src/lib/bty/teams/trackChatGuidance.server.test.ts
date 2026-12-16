import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scheduleTrackChatGuidance } from "./trackChatGuidance.server";

const { after, getBotFrameworkToken, sendProactiveCard, buildAnnouncementInboxDeepLink } = vi.hoisted(() => ({
  after: vi.fn<(callback: () => Promise<void>) => void>(),
  getBotFrameworkToken: vi.fn(), sendProactiveCard: vi.fn(), buildAnnouncementInboxDeepLink: vi.fn(),
}));

vi.mock("next/server", () => ({ after }));
vi.mock("./botToken.server", () => ({ getBotFrameworkToken }));
vi.mock("./proactiveConversation.server", () => ({ sendProactiveCard }));
vi.mock("@/domain/teams/announcementTarget", () => ({ buildAnnouncementInboxDeepLink }));

const serviceUrl = "https://smba.trafficmanager.net/amer/";
const params = { serviceUrl, conversationId: "personal-chat-private", locale: "en" as const };
const requestUrl = "https://teams.microsoft.com/l/entity/bty/btyHome?context=inbox";
const callback = () => after.mock.calls[0]![0]();

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  buildAnnouncementInboxDeepLink.mockReturnValue(requestUrl);
  getBotFrameworkToken.mockResolvedValue({ ok: true, token: "secret-connector-token" });
  sendProactiveCard.mockResolvedValue({ ok: true });
});
afterEach(() => vi.restoreAllMocks());

describe("Teams personal chat navigation", () => {
  it("sends one localized card to the incoming personal conversation after responding", async () => {
    scheduleTrackChatGuidance({ ...params, locale: "ko" });
    expect(after).toHaveBeenCalledOnce();
    expect(getBotFrameworkToken).not.toHaveBeenCalled();
    expect(sendProactiveCard).not.toHaveBeenCalled();
    await callback();
    expect(sendProactiveCard).toHaveBeenCalledOnce();
    expect(sendProactiveCard).toHaveBeenCalledWith({
      serviceUrl, conversationId: params.conversationId, token: "secret-connector-token",
      card: expect.objectContaining({ actions: [{ type: "Action.OpenUrl", title: "BTY에서 요청 열기", url: requestUrl }] }),
    });
  });

  it.each([
    "http://smba.trafficmanager.net/amer/",
    "https://smba.trafficmanager.net.example.test/amer/",
    "https://secret@smba.trafficmanager.net/amer/",
    "https://smba.trafficmanager.net/amer/?redirect=1",
    "https://smba.trafficmanager.net/amer/#fragment",
    "https://localhost/",
    "not-a-url",
  ])("does not offer credentials to an unapproved Connector %s", url => {
    scheduleTrackChatGuidance({ ...params, serviceUrl: url });
    expect(after).not.toHaveBeenCalled();
    expect(getBotFrameworkToken).not.toHaveBeenCalled();
    expect(sendProactiveCard).not.toHaveBeenCalled();
  });

  it("makes no send when the inbox destination is unavailable", () => {
    buildAnnouncementInboxDeepLink.mockReturnValue(null);
    scheduleTrackChatGuidance(params);
    expect(after).not.toHaveBeenCalled();
    expect(getBotFrameworkToken).not.toHaveBeenCalled();
  });

  it("never retries a response whose send outcome is ambiguous", async () => {
    sendProactiveCard.mockResolvedValue({ ok: false, failure: "unreachable", ambiguous: true });
    scheduleTrackChatGuidance(params);
    await callback();
    expect(sendProactiveCard).toHaveBeenCalledOnce();
    expect(console.warn).toHaveBeenCalledWith("[teams-chat-guidance] unavailable", { reason: "unreachable", ambiguous: true });
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toMatch(/secret-connector-token|personal-chat-private|trafficmanager/);
  });

  it("stops when bot credentials are unavailable", async () => {
    getBotFrameworkToken.mockResolvedValue({ ok: false, reason: "credential_missing" });
    scheduleTrackChatGuidance(params);
    await callback();
    expect(sendProactiveCard).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledWith("[teams-chat-guidance] unavailable", { reason: "credential_missing" });
  });

  it("contains delivery exceptions without echoing their content", async () => {
    sendProactiveCard.mockRejectedValue(new Error("secret-connector-token personal-chat-private"));
    scheduleTrackChatGuidance(params);
    await expect(callback()).resolves.toBeUndefined();
    expect(console.warn).toHaveBeenCalledWith("[teams-chat-guidance] unavailable", { reason: "callback_failed" });
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toMatch(/secret-connector-token|personal-chat-private/);
  });

  it("leaves the incoming activity usable when background work is unavailable", () => {
    after.mockImplementation(() => { throw new Error("no request context"); });
    expect(() => scheduleTrackChatGuidance(params)).not.toThrow();
    expect(sendProactiveCard).not.toHaveBeenCalled();
  });
});
