import { PUSH_KINDS, type PushKind, type PushLocale } from "@/domain/push/pushTypes";
import { isPushUuid } from "./pushConfig.server";

const COPY: Record<PushLocale, Record<PushKind, string>> = {
  en: { saved_reminder: "You have a saved item to revisit in BTY.", track_request: "You have a new request in BTY.", track_response: "Your BTY request has an update.", track_reply: "You have a new reply in BTY." },
  ko: { saved_reminder: "BTY에서 다시 볼 저장 항목이 있습니다.", track_request: "BTY에 새 요청이 있습니다.", track_response: "BTY 요청에 새 반응이 있습니다.", track_reply: "BTY에 새 답장이 있습니다." },
};

/** Never accept resource URLs, user identifiers, source text or response text into a push payload. */
export function buildPrivatePushPayload(notificationId: string, kind: PushKind, locale: PushLocale) {
  if (!isPushUuid(notificationId) || (locale !== "en" && locale !== "ko") || !PUSH_KINDS.includes(kind)) throw new Error("invalid_push_payload");
  return { title: "BTY", body: COPY[locale][kind], data: { notificationId, locale } } as const;
}
