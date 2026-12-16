import { describe, expect, it } from "vitest";
import { buildTrackChatGuidanceCard, parseTrackChatGuidance } from "./trackChatGuidance";

const tenantId = "11111111-1111-1111-1111-111111111111";
const aadObjectId = "22222222-2222-2222-2222-222222222222";
const message = {
  type: "message", channelId: "msteams", text: "yes", locale: "en-US",
  channelData: { tenant: { id: tenantId } },
  from: { id: "29:verified-human", aadObjectId, role: "user" },
  conversation: { id: "personal-bty-thread", conversationType: "personal" },
};

describe("personal Teams chat guidance", () => {
  it.each(["yes", "understood", "an unrelated question"])("guides %s to the inbox without interpreting it", text => {
    expect(parseTrackChatGuidance({ ...message, text }, tenantId)).toEqual({
      conversationId: "personal-bty-thread", locale: "en",
    });
  });

  it("uses Korean when the verified incoming message requests it", () => {
    expect(parseTrackChatGuidance({ ...message, locale: "ko-KR" }, tenantId)?.locale).toBe("ko");
  });

  it.each([
    { type: "invoke" },
    { channelId: "webchat" },
    { text: "   " },
    { text: { body: "yes" } },
    { value: {} },
    { value: { action: "acknowledge" } },
    { conversation: { id: "channel-thread", conversationType: "channel" } },
    { conversation: { id: "group-thread", conversationType: "groupChat" } },
    { conversation: { id: " ", conversationType: "personal" } },
    { from: { id: "28:a-bot", aadObjectId, role: "bot" } },
    { from: { id: "28:a-bot", aadObjectId } },
    { from: { id: "29:user", email: "same-person@example.test" } },
    { from: { aadObjectId: "not-an-object-id" } },
    { channelData: { tenant: { id: "33333333-3333-3333-3333-333333333333" } } },
    { channelData: { tenant: { id: "not-a-tenant" } } },
  ])("refuses unsupported or untrusted activity %j", override => {
    expect(parseTrackChatGuidance({ ...message, ...override }, tenantId)).toBeNull();
  });

  it.each([undefined, "", "not-a-tenant"])("requires a configured tenant %s", configured => {
    expect(parseTrackChatGuidance(message, configured)).toBeNull();
  });

  it.each([null, [], "message", 42])("refuses malformed activity %j", activity => {
    expect(parseTrackChatGuidance(activity, tenantId)).toBeNull();
  });

  it.each(["en", "ko"] as const)("%s card sends the user to BTY without a submission action", locale => {
    const requestUrl = "https://teams.microsoft.com/l/entity/bty/btyHome?context=inbox";
    const card = buildTrackChatGuidanceCard(locale, requestUrl);
    expect(card.body).toEqual([expect.objectContaining({ text: locale === "ko"
      ? "이 답변은 제출되지 않았습니다. BTY에서 요청을 열어 확인하거나 응답을 제출해 주세요."
      : "Your reply has not been submitted. Open the request in BTY to acknowledge or submit a response." })]);
    expect(card.actions).toEqual([{
      type: "Action.OpenUrl", title: locale === "ko" ? "BTY에서 요청 열기" : "Open requests in BTY", url: requestUrl,
    }]);
  });
});
