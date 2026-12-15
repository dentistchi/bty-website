import { after } from "next/server";
import { buildAnnouncementInboxDeepLink } from "@/domain/teams/announcementTarget";
import { buildTrackChatGuidanceCard } from "@/domain/teams/trackChatGuidance";
import { getBotFrameworkToken } from "./botToken.server";
import { sendProactiveCard } from "./proactiveConversation.server";

const CONNECTOR_ORIGINS = new Set([
  "https://smba.trafficmanager.net",
  "https://smba.infra.gcc.teams.microsoft.com",
  "https://smba.infra.gov.teams.microsoft.us",
  "https://smba.infra.dod.teams.microsoft.us",
]);

/** The route supplies an authenticated personal conversation and verified service URL. */
export function scheduleTrackChatGuidance(params: {
  serviceUrl: string;
  conversationId: string;
  locale: "en" | "ko";
}): void {
  try {
    const connector = new URL(params.serviceUrl);
    if (!CONNECTOR_ORIGINS.has(connector.origin) || connector.username || connector.password || connector.search || connector.hash) {
      console.warn("[teams-chat-guidance] unavailable", { reason: "routing_rejected" });
      return;
    }
  } catch {
    console.warn("[teams-chat-guidance] unavailable", { reason: "routing_rejected" });
    return;
  }

  const requestUrl = buildAnnouncementInboxDeepLink();
  if (!requestUrl) {
    console.warn("[teams-chat-guidance] unavailable", { reason: "destination_unavailable" });
    return;
  }
  try {
    after(async () => {
      try {
        const token = await getBotFrameworkToken();
        if (!token.ok) {
          console.warn("[teams-chat-guidance] unavailable", { reason: token.reason });
          return;
        }
        const sent = await sendProactiveCard({
          token: token.token,
          serviceUrl: params.serviceUrl,
          conversationId: params.conversationId,
          card: buildTrackChatGuidanceCard(params.locale, requestUrl),
        });
        if (!sent.ok) {
          console.warn("[teams-chat-guidance] unavailable", { reason: sent.failure, ambiguous: sent.ambiguous });
        }
      } catch {
        console.warn("[teams-chat-guidance] unavailable", { reason: "callback_failed" });
      }
    });
  } catch {
    console.warn("[teams-chat-guidance] unavailable", { reason: "background_unavailable" });
  }
}
