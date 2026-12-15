/** Push is an invitation to open owned BTY data, never task completion or identity. */
export const PUSH_KINDS = ["saved_reminder", "track_request", "track_response", "track_reply"] as const;
export type PushKind = (typeof PUSH_KINDS)[number];
export type PushLocale = "en" | "ko";
export type PushTransport = "apns" | "webpush";

export type PushDestination =
  | { kind: "saved"; captureId: string }
  | { kind: "announcement"; announcementId: string; role: "recipient" | "host" };

export type PushPreferences = {
  enabled: boolean;
  saved: boolean;
  requests: boolean;
  replies: boolean;
};

/** A claim is revalidated against the current account binding immediately before sending. */
export type PushDeliveryClaim = {
  delivery_id: string;
  event_id: string;
  subscription_id: string;
  binding_id: string;
  claim_token: string;
  transport: PushTransport;
  locale: PushLocale;
  kind: PushKind;
  expires_at: string;
  apns_token: string | null;
  apns_environment: "sandbox" | "production" | null;
  endpoint: string | null;
  p256dh: string | null;
  auth: string | null;
};

export type PushSendResult =
  | { outcome: "accepted" }
  | { outcome: "retry"; retryAfterSeconds: number }
  | { outcome: "invalid_subscription" | "permanent" | "unknown" };

export const PUSH_BINDING_COOKIE = "bty_push_binding";
