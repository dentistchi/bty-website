"use client";

import { useEffect, useRef, useState } from "react";
import AppTabBar, { type AppTabKey } from "@/components/app-shell/AppTabBar";
import ReviewDemoTrack, { type ReviewTrackId } from "./ReviewDemoTrack";
import ReviewDemoTraining from "./ReviewDemoTraining";

const DEMO_TABS = ["today", "learn"] as const;

export default function ReviewDemo({ locale }: { locale: "en" | "ko" }) {
  const ko = locale === "ko";
  const [tab, setTab] = useState<AppTabKey>("today");
  const [activeRequest, setActiveRequest] = useState<ReviewTrackId | null>(null);
  const [trainingOpen, setTrainingOpen] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [response, setResponse] = useState<string | null>(null);
  const [trainingCompleted, setTrainingCompleted] = useState(false);
  const scroll = useRef<HTMLElement>(null);
  const detailOpen = Boolean(activeRequest || trainingOpen);

  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [tab, activeRequest, trainingOpen]);

  function selectTab(next: AppTabKey) {
    setTab(next);
    setActiveRequest(null);
    setTrainingOpen(false);
  }

  return (
    <div className="mx-auto flex h-[100dvh] w-full flex-col overflow-hidden bg-[#0B1F3A] text-white">
      <header className="shrink-0 border-b border-white/10 px-5 pt-[max(0.75rem,env(safe-area-inset-top))]">
        <div className="mx-auto flex max-w-2xl flex-wrap items-center justify-between gap-x-3 py-1">
          <span className="text-sm font-medium text-[#E4C28B]">
            {ko ? "심사용 데모 · 샘플 데이터" : "App Review Demo · Sample data"}
          </span>
          <a
            href={`/${locale}/bty/login`}
            className="inline-flex min-h-11 items-center text-sm font-medium text-white/80 underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4"
          >
            {ko ? "데모 나가기" : "Exit demo"}
          </a>
        </div>
      </header>

      <main ref={scroll} className="mx-auto w-full max-w-2xl flex-1 overflow-y-auto px-5 py-6" aria-label={ko ? "BTY 심사용 데모" : "BTY App Review Demo"}>
        {!detailOpen ? (
          <h1 className="mb-6 text-3xl font-semibold tracking-tight">
            {tab === "today" ? (ko ? "오늘" : "Today") : (ko ? "배우기" : "Learn")}
          </h1>
        ) : null}
        {tab === "today" ? (
          <ReviewDemoTrack
            locale={locale}
            activeRequest={activeRequest}
            onOpen={setActiveRequest}
            onBack={() => setActiveRequest(null)}
            acknowledged={acknowledged}
            response={response}
            onAcknowledge={() => setAcknowledged(true)}
            onRespond={(answer) => setResponse((previous) => previous ?? answer)}
          />
        ) : (
          <ReviewDemoTraining
            locale={locale}
            open={trainingOpen}
            completed={trainingCompleted}
            onOpen={() => setTrainingOpen(true)}
            onBack={() => setTrainingOpen(false)}
            onComplete={() => setTrainingCompleted(true)}
          />
        )}
      </main>

      {!detailOpen ? <AppTabBar active={tab} onSelect={selectTab} locale={locale} tabs={DEMO_TABS} /> : null}
    </div>
  );
}
