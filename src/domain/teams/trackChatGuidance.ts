import { normalizeMicrosoftIdentity } from "@/domain/identity-link/microsoftIdentity";
import { readActivityIdentity } from "./invokeActivity";

type TrackChatGuidance = { conversationId: string; locale: "en" | "ko" };

/** Read only after Bot Framework authentication. Chat text never supplies response evidence. */
export function parseTrackChatGuidance(
  activity: unknown,
  configuredTenantId: string | undefined,
): TrackChatGuidance | null {
  if (!activity || typeof activity !== "object" || Array.isArray(activity)) return null;
  const message = activity as {
    type?: unknown; channelId?: unknown; text?: unknown; value?: unknown; locale?: unknown;
    conversation?: { id?: unknown; conversationType?: unknown };
    from?: { id?: unknown; role?: unknown };
  };
  if (message.type !== "message" || message.channelId !== "msteams" || message.value != null) return null;
  if (typeof message.text !== "string" || !message.text.trim()) return null;
  if (message.conversation?.conversationType !== "personal") return null;
  const conversationId = message.conversation.id;
  if (typeof conversationId !== "string" || !conversationId.trim()) return null;
  if (message.from?.role === "bot" || (typeof message.from?.id === "string" && message.from.id.startsWith("28:"))) return null;

  const identity = readActivityIdentity(activity);
  if (!identity) return null;
  const normalized = normalizeMicrosoftIdentity(identity.tenantId, identity.aadObjectId);
  if (!normalized.ok || normalized.tuple.tenantId !== configuredTenantId?.trim().toLowerCase()) return null;

  return {
    conversationId: conversationId.trim(),
    locale: typeof message.locale === "string" && message.locale.toLowerCase().startsWith("ko") ? "ko" : "en",
  };
}

/** A navigation prompt. It carries no completion action and never repeats the received text. */
export function buildTrackChatGuidanceCard(locale: "en" | "ko", requestUrl: string) {
  return {
    $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
    type: "AdaptiveCard",
    version: "1.4",
    body: [{
      type: "TextBlock",
      wrap: true,
      text: locale === "ko"
        ? "이 답변은 제출되지 않았습니다. BTY에서 요청을 열어 확인하거나 응답을 제출해 주세요."
        : "Your reply has not been submitted. Open the request in BTY to acknowledge or submit a response.",
    }],
    actions: [{
      type: "Action.OpenUrl",
      title: locale === "ko" ? "BTY에서 요청 열기" : "Open requests in BTY",
      url: requestUrl,
    }],
  };
}
