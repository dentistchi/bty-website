"use client";
import { openSourceLink } from "@/lib/bty/teams/openSourceLink";
import { useEffect, useRef, useState } from "react";
import { TRACKING_COPY, trackingComplete, type TrackingEvidence } from "@/domain/announcement/trackingEvidence";
import AnnouncementConversation from "./AnnouncementConversation";
import TrackConversation from "./TrackConversation";
export function AnnouncementEvidenceCard({ item, locale, onChanged, focusKey }: {
  item: TrackingEvidence & {
    announcementId: string; hostFraming: string; sourceUrl: string | null;
    recipientId?: string; hostDisplay?: string | null; sharedSourceText?: string | null;
    responseText?: string | null; hostAvailable?: boolean; status?: "active" | "closed";
    messageCount?: number;
  };
  locale: "en" | "ko"; onChanged: () => Promise<void>;
  focusKey?: string | null;
}) {
  const t = TRACKING_COPY[locale];
  const readOnly = item.hostAvailable === false || item.status === "closed";
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const cardRef = useRef<HTMLElement | null>(null);
  const appliedFocus = useRef<string | null>(null);
  async function record(action: "open" | "acknowledge" | "respond") {
    if (busy) return;
    if (readOnly) {
      if (action === "open") setOpen(true);
      return;
    }
    setBusy(true); setFailed(false);
    try {
      const res = await fetch(`/api/bty/announcements/${encodeURIComponent(item.announcementId)}/evidence`, {
        method: "POST", credentials: "include", headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, ...(action === "respond" ? { text } : {}) }),
      });
      if (!res.ok) { setFailed(true); return; }
      if (action === "open") setOpen(true);
      await onChanged();
    } catch { setFailed(true); } finally { setBusy(false); }
  }
  useEffect(() => {
    if (!focusKey || appliedFocus.current === focusKey) return;
    appliedFocus.current = focusKey;
    // Opening from a notification records only that the request was opened. Confirmation and
    // written replies still require the person's deliberate action on the existing controls.
    setOpen(true);
    cardRef.current?.focus({ preventScroll: true });
    cardRef.current?.scrollIntoView?.({ block: "center", behavior: "smooth" });
    if (!item.openedAt && !readOnly) void record("open");
  }, [focusKey]);
  return <article ref={cardRef} tabIndex={-1} data-announcement={item.announcementId} data-focused={focusKey ? "1" : "0"} className={`flex flex-col gap-3 rounded-2xl border p-4 ${focusKey ? "border-[#C9A66B]" : "border-white/10"}`} data-testid="announcement-evidence">
    <h3>{item.trackingMode === "response" ? t.response : t.acknowledgment}</h3>
    {!open ? <button className="min-h-11" disabled={busy} onClick={() => void record("open")}>{t.open}</button> : <>
      <p className="text-xs text-white/60">{locale === "ko" ? "보낸 사람" : "From"}{" · "}{item.hostDisplay?.trim() || (locale === "ko" ? "이름을 확인할 수 없습니다" : "Name unavailable")}</p>
      {item.sharedSourceText ? <section aria-label={locale === "ko" ? "선택한 원본 메시지" : "Selected original message"}>
        <h4 className="text-xs text-white/60">{locale === "ko" ? "선택한 원본 메시지" : "Selected original message"}</h4>
        <p className="mt-1 whitespace-pre-wrap break-words" data-testid="announcement-shared-source">{item.sharedSourceText}</p>
      </section> : <p className="text-xs text-white/60" data-testid="announcement-source-unavailable">
        {locale === "ko" ? "이 요청에는 원본 메시지 내용이 저장되어 있지 않습니다." : "The original message was not saved with this request."}
      </p>}
      <section aria-label={locale === "ko" ? "보낸 사람의 안내 또는 질문" : "Sender’s note or question"}>
        <h4 className="text-xs text-white/60">{locale === "ko" ? "보낸 사람의 안내 또는 질문" : "Sender’s note or question"}</h4>
        <p className="mt-1 whitespace-pre-wrap break-words">{item.hostFraming}</p>
      </section>
      {item.sourceUrl ? <a href={item.sourceUrl} target="_blank" rel="noopener noreferrer" onClick={e => { e.preventDefault(); void openSourceLink(item.sourceUrl).then(ok => { if (!ok) setFailed(true); }); }}>{t.source}</a> : null}
      {readOnly ? <p role="status">{locale === "ko" ? "이 요청은 기록으로만 볼 수 있습니다." : "This request is read-only."}</p> : trackingComplete(item) ? <p>{t.complete}</p> : item.trackingMode === "response" ? <>
        <p className="text-sm text-white/75">{locale === "ko" ? "아래에 첫 답변을 제출하면 보낸 사람과 BTY에서 비공개 대화를 이어갈 수 있습니다." : "Submit your response below to continue a private conversation with the sender in BTY."}</p>
        <label htmlFor={`answer-${item.announcementId}`}>{t.answer}</label>
        <textarea id={`answer-${item.announcementId}`} maxLength={1000} value={text} onChange={e => setText(e.target.value)} />
        <button className="min-h-11" disabled={busy || !text.trim()} onClick={() => void record("respond")}>{t.submit}</button>
      </> : <>
        <p className="text-sm text-white/75">{locale === "ko" ? "메시지와 안내를 읽은 뒤 ‘확인했습니다’를 눌러 주세요." : "Read the message and note, then press ‘I acknowledge’."}</p>
        <button className="min-h-11" disabled={busy} onClick={() => void record("acknowledge")}>{t.acknowledge}</button>
      </>}
      {item.trackingMode === "response" && item.recipientId ? <AnnouncementConversation
        key={item.recipientId} recipientId={item.recipientId} locale={locale} role="RECIPIENT"
        initialResponseText={item.responseText} initialResponseAt={item.responseSubmittedAt}
        counterpartName={item.hostDisplay} readOnly={readOnly} onChanged={onChanged}
      /> : item.recipientId && (item.messageCount ?? 0) > 0 ? <TrackConversation
        recipientId={item.recipientId} locale={locale} counterpartName={item.hostDisplay}
        readOnly onChanged={onChanged}
      /> : null}
    </>}
    {failed ? <p role="alert">{t.failed}</p> : null}
  </article>;
}
