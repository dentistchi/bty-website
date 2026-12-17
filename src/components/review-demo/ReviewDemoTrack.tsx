"use client";

import { useState, type FormEvent } from "react";
import { TRACKING_COPY, TRACKING_MODES, type TrackingMode } from "@/domain/announcement/trackingEvidence";

export type ReviewTrackId = TrackingMode;

type Locale = keyof typeof TRACKING_COPY;

const COPY = {
  en: {
    heading: "Track requests",
    back: "Back to Today",
    from: "From",
    sender: "Jamie Lee",
    original: "Original message (sample)",
    note: "Sender’s note",
    requests: {
      acknowledgment: {
        title: "Confirm the team huddle",
        original: "Our next team huddle is at 9 AM in the break room.",
        note: "Please confirm that you saw the schedule.",
      },
      response: {
        title: "Share handoff feedback",
        original: "We are updating the shift handoff checklist. It currently lists each open task, its owner, and its due time.",
        note: "What would make the checklist clearer for the next shift?",
      },
    },
  },
  ko: {
    heading: "받은 Track 요청",
    back: "오늘로 돌아가기",
    from: "보낸 사람",
    sender: "제이미 리",
    original: "원본 메시지 (샘플)",
    note: "보낸 사람의 안내",
    requests: {
      acknowledgment: {
        title: "팀 미팅 일정 확인",
        original: "다음 팀 미팅은 오전 9시에 휴게실에서 진행합니다.",
        note: "일정을 확인하셨다면 확인 버튼을 눌러 주세요.",
      },
      response: {
        title: "인수인계 체크리스트 의견",
        original: "교대 시 사용하는 인수인계 체크리스트를 업데이트하고 있습니다. 현재는 남은 업무, 담당자, 완료 시각을 기록합니다.",
        note: "다음 근무자가 체크리스트를 더 쉽게 이해하려면 어떤 항목이 필요할까요?",
      },
    },
  },
} as const;

const actionClass = "min-h-11 rounded-xl bg-[#C9A66B] px-4 py-2.5 font-semibold text-[#0B1F3A] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#C9A66B] disabled:cursor-not-allowed disabled:opacity-50";

type Props = {
  locale: Locale;
  activeRequest: ReviewTrackId | null;
  onOpen: (id: ReviewTrackId) => void;
  onBack: () => void;
  acknowledged: boolean;
  response: string | null;
  onAcknowledge: () => void;
  onRespond: (text: string) => void;
};

function RequestDetail({
  locale, activeRequest, onBack, acknowledged, response, onAcknowledge, onRespond,
}: Omit<Props, "activeRequest" | "onOpen"> & { activeRequest: ReviewTrackId }) {
  const copy = COPY[locale];
  const tracking = TRACKING_COPY[locale];
  const request = copy.requests[activeRequest];
  const [draft, setDraft] = useState("");

  function submitResponse(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const message = draft.trim();
    if (response === null && message) onRespond(message);
  }

  return (
    <div className="flex flex-col gap-4">
      <button type="button" onClick={onBack} className="min-h-11 self-start rounded-lg px-2 text-sm font-medium text-[#E2CDA5]">
        <span aria-hidden="true">← </span>{copy.back}
      </button>
      <article aria-labelledby="demo-track-title" className="space-y-5 rounded-2xl border border-white/10 bg-white/[0.04] p-4 sm:p-5">
        <header className="space-y-1.5">
          <p className="text-sm font-medium text-[#E2CDA5]">{tracking[activeRequest]}</p>
          <h1 id="demo-track-title" className="text-2xl font-semibold leading-tight text-white">{request.title}</h1>
          <p className="text-sm text-white/70">{copy.from} · {copy.sender}</p>
        </header>

        <div className="space-y-1 rounded-xl bg-black/20 p-3.5">
          <h2 className="text-sm font-medium text-white/65">{copy.original}</h2>
          <p className="leading-relaxed text-white/90">{request.original}</p>
        </div>
        <div className="space-y-1">
          <h2 className="text-sm font-medium text-white/65">{copy.note}</h2>
          <p className="leading-relaxed text-white/90">{request.note}</p>
        </div>

        {activeRequest === "acknowledgment" ? (
          acknowledged ? (
            <p role="status" className="rounded-xl bg-[#C9A66B]/10 px-4 py-3 font-medium text-[#E2CDA5]">{tracking.acknowledged}</p>
          ) : (
            <button type="button" onClick={onAcknowledge} className={`${actionClass} w-full`}>{tracking.acknowledge}</button>
          )
        ) : response !== null ? (
          <div className="space-y-2 rounded-xl bg-[#C9A66B]/10 p-4">
            <p role="status" className="font-medium text-[#E2CDA5]">{tracking.responded}</p>
            <p className="whitespace-pre-wrap leading-relaxed text-white/90 [overflow-wrap:anywhere]">{response}</p>
          </div>
        ) : (
          <form onSubmit={submitResponse} className="grid gap-3">
            <label htmlFor="demo-track-response" className="text-sm font-medium text-white/85">{tracking.answer}</label>
            <textarea
              id="demo-track-response"
              maxLength={1000}
              rows={4}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              className="w-full resize-y rounded-xl border border-white/20 bg-black/20 px-3 py-2.5 text-base text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C9A66B]"
            />
            <button type="submit" disabled={!draft.trim()} className={actionClass}>{tracking.submit}</button>
          </form>
        )}
      </article>
    </div>
  );
}

export default function ReviewDemoTrack({ activeRequest, onOpen, ...props }: Props) {
  if (activeRequest) return <RequestDetail key={activeRequest} activeRequest={activeRequest} {...props} />;

  const { locale, acknowledged, response } = props;
  const copy = COPY[locale];
  const tracking = TRACKING_COPY[locale];
  const completed = { acknowledgment: acknowledged, response: response !== null };

  return (
    <section aria-labelledby="demo-track-list-title" className="space-y-3">
      <h2 id="demo-track-list-title" className="text-lg font-semibold text-white">{copy.heading}</h2>
      {TRACKING_MODES.map((id) => (
        <article key={id} aria-label={copy.requests[id].title} className="space-y-3 rounded-2xl border border-white/10 bg-white/[0.04] p-4">
          <div className="space-y-1">
            <p className="text-sm font-medium text-[#E2CDA5]">{completed[id] ? tracking.complete : tracking[id]}</p>
            <h3 className="text-base font-semibold text-white">{copy.requests[id].title}</h3>
            <p className="text-sm text-white/70">{copy.from} · {copy.sender}</p>
          </div>
          <button
            type="button"
            onClick={() => onOpen(id)}
            aria-label={`${tracking.open} · ${copy.requests[id].title}`}
            className="min-h-11 rounded-xl border border-[#C9A66B]/40 px-4 py-2 text-sm font-medium text-[#E2CDA5] hover:bg-[#C9A66B]/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C9A66B]"
          >
            {tracking.open}
          </button>
        </article>
      ))}
    </section>
  );
}
