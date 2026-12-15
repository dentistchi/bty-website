"use client";

import type { ThreadRole } from "@/domain/announcement/announcementThread";
import TrackConversation from "./TrackConversation";

/** The initial response is evidence; subsequent replies use the existing private Track thread. */
export default function AnnouncementConversation({
  recipientId,
  locale,
  role,
  initialResponseText,
  initialResponseAt,
  counterpartName,
  readOnly,
  onChanged,
}: {
  recipientId: string;
  locale: "en" | "ko";
  role: ThreadRole;
  initialResponseText?: string | null;
  initialResponseAt?: string | null;
  counterpartName?: string | null;
  readOnly?: boolean;
  onChanged?: () => void;
}) {
  // A timestamp from the canonical evidence read, not the presence of draft text, opens replies.
  const submitted = Boolean(initialResponseAt);
  const ko = locale === "ko";
  const sentAt = initialResponseAt ? new Date(initialResponseAt) : null;
  const time = sentAt && !Number.isNaN(sentAt.getTime())
    ? sentAt.toLocaleString(ko ? "ko-KR" : "en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
    : null;

  return (
    <section className="flex flex-col gap-3" data-testid="announcement-conversation" data-recipient={recipientId}>
      {submitted && initialResponseText ? (
        <article data-testid="announcement-initial-response" className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-3">
          <div className="flex flex-wrap items-baseline gap-2 text-xs text-white/60">
            <span>{ko ? "첫 답변" : "Initial response"}</span>
            <span>{role === "RECIPIENT" ? (ko ? "나" : "You") : (counterpartName?.trim() || (ko ? "받은 사람" : "Recipient"))}</span>
            {time ? <time dateTime={initialResponseAt!}>{time}</time> : null}
          </div>
          <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-6 text-white/80">{initialResponseText}</p>
        </article>
      ) : (
        <p data-testid="announcement-response-pending" className="text-xs text-white/60">
          {role === "RECIPIENT"
            ? (ko ? "위에서 첫 답변을 제출하면 이곳에서 대화를 이어갈 수 있습니다." : "Submit your response above to continue the conversation here.")
            : (ko ? "아직 첫 답변이 제출되지 않았습니다." : "No initial response has been submitted yet.")}
        </p>
      )}
      <TrackConversation
        // A different person is a different conversation, including draft text and retry nonce.
        key={recipientId}
        recipientId={recipientId}
        locale={locale}
        counterpartName={counterpartName}
        readOnly={readOnly || (role === "RECIPIENT" && !submitted)}
        onChanged={onChanged}
        refreshWhileOpen
      />
    </section>
  );
}
