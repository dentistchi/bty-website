"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { openSourceLink } from "@/lib/bty/teams/openSourceLink";
import { TRACKING_COPY, trackingComplete, type TrackingEvidence } from "@/domain/announcement/trackingEvidence";
import AnnouncementConversation from "./AnnouncementConversation";
import TrackConversation from "./TrackConversation";

type EvidenceAction = "open" | "acknowledge" | "respond";

const primaryButton = "min-h-12 w-full rounded-xl bg-[#EFC47E] px-4 py-3 text-sm font-semibold text-[#0B1F3A] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#EFC47E] disabled:opacity-50";

export function AnnouncementEvidenceCard({ item, locale, onChanged, focusKey, onOpen, onBack, featured = false }: {
  item: TrackingEvidence & {
    announcementId: string; hostFraming: string; sourceUrl: string | null;
    recipientId?: string; hostDisplay?: string | null; sharedSourceText?: string | null;
    responseText?: string | null; hostAvailable?: boolean; status?: "active" | "closed";
    messageCount?: number;
  };
  locale: "en" | "ko"; onChanged: () => Promise<void>;
  focusKey?: string | null;
  onOpen?: () => void;
  onBack?: () => void;
  featured?: boolean;
}) {
  const t = TRACKING_COPY[locale];
  const ko = locale === "ko";
  const responseRequired = item.trackingMode === "response";
  const readOnly = item.hostAvailable === false || item.status === "closed";
  const settled = trackingComplete(item);
  const modeLabel = responseRequired ? t.response : t.acknowledgment;
  const status = responseRequired ? t.responded : t.acknowledged;
  const note = item.hostFraming.trim();
  const firstLine = note.split(/\r?\n/, 1)[0] || modeLabel;
  // Keep a long, single-line note readable in the body without letting it replace the screen title.
  const title = firstLine.length > 100 ? `${firstLine.slice(0, 99).trimEnd()}…` : firstLine;
  const sender = item.hostDisplay?.trim();
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<EvidenceAction | null>(null);
  const [sourceFailed, setSourceFailed] = useState(false);
  const cardRef = useRef<HTMLElement | null>(null);
  const appliedFocus = useRef<string | null>(null);
  const pendingWrite = useRef(false);
  const answerId = useId();
  const open = Boolean(focusKey) || expanded;

  const record = useCallback(async (action: EvidenceAction, answer?: string) => {
    if (pendingWrite.current || readOnly) return;
    pendingWrite.current = true;
    setBusy(true);
    setFailure(null);
    try {
      const res = await fetch(`/api/bty/announcements/${encodeURIComponent(item.announcementId)}/evidence`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, ...(action === "respond" ? { text: answer } : {}) }),
      });
      if (!res.ok) {
        setFailure(action);
        return;
      }
      await onChanged();
    } catch {
      setFailure(action);
    } finally {
      pendingWrite.current = false;
      setBusy(false);
    }
  }, [item.announcementId, onChanged, readOnly]);

  useEffect(() => {
    if (!focusKey || appliedFocus.current === focusKey) return;
    appliedFocus.current = focusKey;
    cardRef.current?.focus({ preventScroll: true });
    cardRef.current?.scrollIntoView?.({ block: "start" });
    // A Teams destination and a native push land on this same component. The open event never
    // submits an acknowledgment or a written response.
    if (!item.openedAt) void record("open");
  }, [focusKey, item.openedAt, record]);

  function openRequest() {
    if (onOpen) {
      onOpen();
      return;
    }
    setExpanded(true);
    if (!item.openedAt) void record("open");
  }

  if (!open) {
    return (
      <article ref={cardRef} tabIndex={-1} data-announcement={item.announcementId} data-focused="0"
        data-testid="announcement-evidence" className={`min-w-0 rounded-2xl border border-white/10 ${featured ? "bg-[#192F49] p-5" : "bg-white/[0.02] p-4"}`}>
        {onOpen ? (
          <>
            <p className={`text-xs font-semibold ${featured && !settled ? "text-[#EFC47E]" : "text-white/65"}`}>
              {settled ? status : modeLabel}
            </p>
            <h3 className={`mt-2 line-clamp-2 break-words font-semibold text-white ${featured ? "text-xl" : "text-base"}`}>{title}</h3>
            {featured && sender ? <p className="mt-2 break-words text-xs text-white/60">{sender}</p> : null}
            <button type="button" onClick={openRequest} className={`mt-4 ${featured ? primaryButton : "min-h-11 rounded-lg border border-white/15 px-4 text-sm font-medium text-white/90"}`}>
              {responseRequired && !settled && !readOnly ? (ko ? "내용 보고 답변하기" : "Open & reply") : (ko ? "내용 보기" : "View request")}
            </button>
          </>
        ) : (
          <>
            <h3 className="font-semibold text-white">{modeLabel}</h3>
            <button type="button" className={`mt-3 ${primaryButton}`} onClick={openRequest}>{t.open}</button>
          </>
        )}
      </article>
    );
  }

  return (
    <article ref={cardRef} tabIndex={-1} data-announcement={item.announcementId} data-focused={focusKey ? "1" : "0"}
      data-testid="announcement-evidence" className="mx-auto flex w-full min-w-0 max-w-2xl flex-col gap-5 text-white">
      {onBack ? (
        <button type="button" onClick={onBack} aria-label={ko ? "오늘로 돌아가기" : "Back to Today"}
          className="min-h-11 self-start rounded-lg pr-4 text-sm font-medium text-white/80">
          <span aria-hidden="true">‹ </span>{ko ? "오늘" : "Today"}
        </button>
      ) : null}
      <header className="min-w-0 space-y-2">
        <p className="text-xs font-semibold text-[#EFC47E]">{modeLabel}</p>
        <h3 className="break-words text-2xl font-semibold leading-tight">{title}</h3>
        <p className="break-words text-sm text-white/65">
          {ko ? "보낸 사람" : "From"}{" · "}{sender || (ko ? "이름을 확인할 수 없습니다" : "Name unavailable")}
        </p>
      </header>

      <div className="min-w-0 space-y-3 rounded-2xl border border-white/10 bg-[#132841] p-4">
        {note !== title ? (
          <section aria-label={ko ? "보낸 사람의 안내 또는 질문" : "Sender’s note or question"}>
            <h4 className="text-xs font-semibold text-white/65">{ko ? "요청 내용" : "Request details"}</h4>
            <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-6">{item.hostFraming}</p>
          </section>
        ) : null}
        {item.sharedSourceText ? (
          <section aria-label={ko ? "선택한 원본 메시지" : "Selected original message"}>
            <h4 className="text-xs font-semibold text-white/65">{ko ? "선택한 원본 메시지" : "Selected original message"}</h4>
            <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-6" data-testid="announcement-shared-source">{item.sharedSourceText}</p>
          </section>
        ) : (
          <p className="text-xs text-white/65" data-testid="announcement-source-unavailable">
            {ko ? "이 요청에는 원본 메시지 내용이 저장되어 있지 않습니다." : "The original message was not saved with this request."}
          </p>
        )}
        {item.sourceUrl ? (
          <a href={item.sourceUrl} target="_blank" rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center rounded-lg text-sm font-semibold text-[#EFC47E] hover:underline"
            onClick={e => {
              e.preventDefault();
              void openSourceLink(item.sourceUrl).then(ok => setSourceFailed(!ok));
            }}>{t.source}</a>
        ) : null}
        {sourceFailed ? <p role="alert" className="text-sm text-white/75">
          {ko ? "원본 메시지를 열지 못했습니다. 다시 시도하세요." : "Couldn't open the original message. Please try again."}
        </p> : null}
      </div>

      {failure ? (
        <div className="rounded-xl border border-white/15 px-4 py-3 text-sm text-white/85">
          <p role="alert">{t.failed}</p>
          {failure === "open" && !readOnly ? <button type="button" disabled={busy} onClick={() => void record("open")}
            className="min-h-11 font-semibold text-[#EFC47E]">{ko ? "다시 시도" : "Retry"}</button> : null}
        </div>
      ) : null}
      {readOnly ? (
        <p role="status" className="text-sm text-white/65">{ko ? "이 요청은 기록으로만 볼 수 있습니다." : "This request is read-only."}</p>
      ) : settled ? (
        <p role="status" className="rounded-xl bg-white/[0.05] px-4 py-3 text-sm font-semibold">{onBack ? status : t.complete}</p>
      ) : responseRequired ? (
        <form className="flex min-w-0 flex-col gap-3" onSubmit={e => {
          e.preventDefault();
          if (draft.trim()) void record("respond", draft.trim());
        }}>
          <label htmlFor={answerId} className="text-lg font-semibold">{t.answer}</label>
          <textarea id={answerId} maxLength={1000} value={draft} onChange={e => setDraft(e.target.value)}
            className="min-h-32 w-full resize-y rounded-xl border border-white/20 bg-[#192F49] px-4 py-3 text-base leading-6 text-white focus:border-[#EFC47E] focus:outline-none" />
          <p className="text-xs leading-5 text-white/65">{ko ? "답변은 요청을 보낸 사람에게 전달됩니다." : "Your response is shared with the sender."}</p>
          <button type="submit" className={primaryButton} disabled={busy || !draft.trim()}>{t.submit}</button>
        </form>
      ) : (
        <button type="button" className={primaryButton} disabled={busy} onClick={() => void record("acknowledge")}>{t.acknowledge}</button>
      )}

      {responseRequired && item.recipientId && (settled || readOnly || (item.messageCount ?? 0) > 0) ? (
        <AnnouncementConversation key={item.recipientId} recipientId={item.recipientId} locale={locale} role="RECIPIENT"
          initialResponseText={item.responseText} initialResponseAt={item.responseSubmittedAt}
          counterpartName={item.hostDisplay} readOnly={readOnly} onChanged={onChanged} />
      ) : !responseRequired && item.recipientId && (item.messageCount ?? 0) > 0 ? (
        <TrackConversation recipientId={item.recipientId} locale={locale} counterpartName={item.hostDisplay}
          readOnly onChanged={onChanged} />
      ) : null}
    </article>
  );
}
