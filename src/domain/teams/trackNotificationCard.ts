import { safeSourceUrl } from "@/domain/action-capture/captureSource";
import { buildAnnouncementDeepLink } from "./announcementTarget";
import { buildProactiveMessage } from "./proactiveMessage";

/** Notifications open the canonical BTY request. They never record a chat response. */
export type TrackNotificationCardInput = {
  announcementId: string;
  hostName: string | null;
  hostFraming: string;
  sourceUrl?: string | null;
  trackingMode?: "acknowledgment" | "response" | null;
  needsFirstSignIn?: boolean;
  locale?: "en" | "ko";
};

/** A Teams source link lets Teams check access without republishing a private message. */
export function trackSourceLink(raw: unknown): string | null {
  const safe = safeSourceUrl(raw);
  if (!safe) return null;
  const url = new URL(safe);
  if (url.username || url.password || url.port) return null;
  if (!["teams.microsoft.com", "teams.cloud.microsoft"].includes(url.hostname.toLowerCase())) return null;
  if (!url.pathname.startsWith("/l/message/")) return null;
  return safe;
}

const block = (text: string, extra: Record<string, unknown> = {}) => ({
  type: "TextBlock", text, wrap: true, ...extra,
});

export function buildTrackNotificationCard(input: TrackNotificationCardInput): Record<string, unknown> {
  const ko = input.locale === "ko";
  const title = input.needsFirstSignIn
    ? (ko ? "BTY에 새 요청이 있습니다" : "You have a request in BTY")
    : input.trackingMode === "response"
      ? (ko ? "답변 요청" : "Response requested")
      : (ko ? "확인 요청" : "Acknowledgment requested");
  const summary = ko
    ? input.needsFirstSignIn
      ? "BTY를 열고 Microsoft 계정으로 로그인하여 요청을 확인하세요."
      : `${input.hostName?.trim() || "팀원"}님의 요청입니다.\n\n${input.hostFraming.trim().slice(0, 1000)}\n\n${input.trackingMode === "acknowledgment" ? "BTY에서 공지를 읽고 확인 버튼을 누르세요." : "BTY에서 요청을 읽고 답변을 제출하세요."} 이 채팅에 쓴 답변은 제출되지 않습니다.`
    : buildProactiveMessage(input);
  const deepLink = buildAnnouncementDeepLink({ announcementId: input.announcementId, role: "recipient", title });
  const source = input.needsFirstSignIn ? null : trackSourceLink(input.sourceUrl);
  const actionTitle = input.needsFirstSignIn
    ? (ko ? "BTY에서 로그인하기" : "Open BTY and sign in")
    : input.trackingMode === "response"
      ? (ko ? "BTY에서 답변하기" : "Respond in BTY")
      : (ko ? "BTY에서 확인하기" : "Acknowledge in BTY");
  return {
    type: "AdaptiveCard", version: "1.4",
    $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
    body: [
      block(title, { weight: "Bolder", size: "Medium" }),
      block(summary),
      ...(!deepLink ? [block(ko ? "Teams에서 BTY → 오늘을 열어 요청을 확인하세요." : "In Teams, open BTY → Today to find your request.")] : []),
    ],
    actions: [
      ...(deepLink ? [{ type: "Action.OpenUrl", title: actionTitle, url: deepLink }] : []),
      ...(source ? [{ type: "Action.OpenUrl", title: ko ? "원본 Teams 메시지 보기" : "Open original Teams message", url: source }] : []),
    ],
  };
}

export function buildTrackReceiptCard(input: {
  announcementId: string;
  hostFraming: string;
  sourceUrl?: string | null;
  locale: "en" | "ko";
}): Record<string, unknown> {
  const ko = input.locale === "ko";
  const title = ko ? "공지 추적을 시작했습니다" : "Tracking started";
  const deepLink = buildAnnouncementDeepLink({ announcementId: input.announcementId, role: "host", title });
  const source = trackSourceLink(input.sourceUrl);
  return {
    type: "AdaptiveCard", version: "1.4",
    $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
    body: [
      block(title, { weight: "Bolder", size: "Medium" }),
      block(input.hostFraming.trim().slice(0, 1000)),
      block(ko ? "이 요청과 수신자의 답변을 BTY에서 확인하세요." : "Review this request and recipients’ responses in BTY."),
      ...(!deepLink ? [block(ko ? "Teams에서 BTY → 오늘 → 공지 추적을 여세요." : "In Teams, open BTY → Today → Track announcement.")] : []),
    ],
    actions: [
      ...(deepLink ? [{ type: "Action.OpenUrl", title: ko ? "BTY에서 답변 현황 보기" : "View responses in BTY", url: deepLink }] : []),
      ...(source ? [{ type: "Action.OpenUrl", title: ko ? "원본 Teams 메시지 보기" : "Open original Teams message", url: source }] : []),
    ],
  };
}
