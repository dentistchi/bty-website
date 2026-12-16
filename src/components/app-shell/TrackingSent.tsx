"use client";

import AnnouncementTrackingSummary from "./AnnouncementTrackingSummary";
import type { HostAnnouncement } from "@/lib/bty/announcement/announcementService.server";
import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import type { AnnouncementFunnel } from "@/domain/announcement/trackedAnnouncement";
import { funnelIsComplete } from "@/domain/announcement/trackedAnnouncement";
import TrackConversation, { NewMessageBadge } from "./TrackConversation";
import TodaySwipeAction, { type TodaySwipeTrayAction } from "./TodaySwipeAction";
import { openSourceLink } from "@/lib/bty/teams/openSourceLink";
import { hostTodayAction } from "@/domain/daily/todayDismissal";
import type { AnnouncementFocusRequest } from "@/domain/teams/announcementTarget";

/**
 * "Tracking" — what the Host asked for, and what came back. Today lane.
 *
 * ★ THE GAP THIS CLOSES, MEASURED (2026-09-02). A real Track succeeded in Teams — announcement
 * `6cfccb92…`, one recipient, written correctly — and the Host could not find it anywhere in BTY.
 * The service (`listHostAnnouncements`), the owner-scoped route (`/api/bty/announcements/host`)
 * and the five-bucket funnel all existed and were correct. **Nothing rendered them.** The route
 * had zero callers. A write with no follow-through is not a tracking feature, so this is the
 * missing surface rather than any new authority or schema.
 *
 * WHY IT IS SAFE TO RENDER WITHOUT A CAPABILITY CHECK. The route is owner-scoped by
 * `owner_user_id` = the session user, so a person who has never tracked anything gets `[]` and
 * this lane does not exist for them. Asking a second question ("are you a Host?") would add a
 * round trip and a second place to get authorization wrong, for the same visible result.
 *
 * WHAT A HOST IS NOT SHOWN. No recipient names, no directory ids, no percentage, no "engagement"
 * score. Five counts that add up, and a plain sentence for the one state people misread.
 */

type HostItem = Pick<HostAnnouncement, "trackingMode" | "tracking" | "audience"> & {
  id: string;
  hostFraming: string;
  sharedSourceText?: string | null;
  createdAt: string;
  previewText: string | null;
  sourceUrl: string | null;
  status: "active" | "closed";
  funnel: AnnouncementFunnel;
  responders: {
    acknowledged: Responder[];
    question: Responder[];
    needHelp: Responder[];
    noResponse: Responder[];
  };
};

type Copy = (typeof COPY)[Locale];

type Responder = {
  recipientId: string;
  display: string | null;
  questionText: string | null;
  respondedAt: string | null;
  handledAt: string | null;
  /** Messages from THIS person the Host has not opened. The Host's own replies never count. */
  unreadCount: number;
  messageCount: number;
  /**
   * The open-request rule OR an unread message from them — computed in the domain, carried here.
   * A stale "handled" no longer suppresses somebody who has since said something new.
   */
  needsAttention: boolean;
};

type Locale = "en" | "ko";

const COPY = {
  en: {
    title: "Track announcement",
    sentTo: (n: number) => (n === 1 ? "Sent to 1 person" : `Sent to ${n} people`),
    gotIt: "Acknowledged",
    question: "Question",
    needHelp: "Help needed",
    noResponse: "No response yet",
    /* The one state a Host will otherwise read as being ignored. Say what is actually true. */
    waiting: "BTY account not linked",
    /* Count wording, because the People Picker gives BTY an id and no name to show. */
    notOpened: (n: number) =>
      n === 1 ? "1 person has no acknowledgment evidence (account not linked)" : `${n} people have no acknowledgment evidence (accounts not linked)`,
    viewResponses: "View responses",
    hideResponses: "Hide",
    someone: "Someone",
    markHandled: "Mark handled",
    remove: "Remove",
    readReply: "Read reply",
    handleFirst: "Handle first",
    openConversation: "Open conversation",
    hideConversation: "Hide conversation",
    handled: "Handled",
    reopen: "Reopen",
    /* What the Host must do next, said as the thing to do rather than a status name. */
    needsReply: "Needs a reply",
    needsHelp: "Needs help from you",
    nothingToDo: "Nothing to do",
    openInTeams: "Open in Teams",
    closed: "Closed",
    error: "Couldn't load what you're tracking.",
    retry: "Retry",
    removeFailed: "Couldn’t remove this from Today. Please try again.",
    handleFailed: "Couldn’t save that change. Please try again.",
    openFailed: "Couldn’t open this message in Teams. Please try again.",
  },
  ko: {
    title: "공지 추적",
    sentTo: (n: number) => `${n}명에게 보냄`,
    gotIt: "확인함",
    question: "질문",
    needHelp: "도움 필요",
    noResponse: "아직 응답 없음",
    waiting: "BTY 계정 미연결",
    notOpened: (n: number) => `${n}명: 확인 증거 없음 (BTY 계정 미연결)`,
    viewResponses: "응답 보기",
    hideResponses: "접기",
    someone: "이름 없음",
    markHandled: "처리 완료",
    remove: "치우기",
    readReply: "답장 확인",
    handleFirst: "먼저 처리",
    openConversation: "대화 열기",
    hideConversation: "대화 접기",
    handled: "처리됨",
    reopen: "다시 열기",
    needsReply: "답변이 필요합니다",
    needsHelp: "도움이 필요합니다",
    nothingToDo: "할 일 없음",
    openInTeams: "Teams에서 열기",
    closed: "종료됨",
    error: "추적 중인 항목을 불러오지 못했습니다.",
    retry: "다시 시도",
    removeFailed: "오늘 화면에서 치우지 못했습니다. 다시 시도해 주세요.",
    handleFailed: "변경 사항을 저장하지 못했습니다. 다시 시도해 주세요.",
    openFailed: "Teams에서 메시지를 열지 못했습니다. 다시 시도해 주세요.",
  },
} as const;

/**
 * Still-open people first: a Host must not read past settled rows to find their next action.
 *
 * ★ THE SORT KEY IS ATTENTION, NOT `handledAt` (this slice changed it, and this is the whole point).
 *
 * It used to be "handled sinks". That was right when a conversation could not continue: once the
 * Host had settled somebody's question, there was nothing more that person could say. Now there is
 * — and a recipient who replies AFTER being marked handled is asking for something nobody has
 * answered. Sorting on `handledAt` would bury them under a flag the Host set before they spoke.
 *
 * `needsAttention` is the server's own rule: the original request is open, OR they have said
 * something new. With no messages it is exactly the old ordering.
 */
function openFirst(people: Responder[]): Responder[] {
  return [...people].sort((a, b) => Number(!a.needsAttention) - Number(!b.needsAttention));
}

/** Relative day, because a Host reads "today" and "yesterday" faster than a date. */
function whenLabel(iso: string, locale: Locale): string {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return "";
  const days = Math.floor((Date.now() - then.getTime()) / 86_400_000);
  if (locale === "ko") return days <= 0 ? "오늘" : days === 1 ? "어제" : `${days}일 전`;
  return days <= 0 ? "Today" : days === 1 ? "Yesterday" : `${days} days ago`;
}

/**
 * One count. Rendered ONLY when it is non-zero.
 *
 * A row of zeroes is noise a person has to read past to find the number that changed, and four
 * empty buckets make a run look like a failure when nobody has simply answered yet.
 */
function Count({ n, label, tone }: { n: number; label: string; tone: "gold" | "quiet" }) {
  if (n <= 0) return null;
  return (
    <span
      data-testid="tracking-count"
      data-label={label}
      data-count={n}
      className={
        "inline-flex items-baseline gap-1.5 rounded-lg px-2.5 py-1 text-[0.78rem] " +
        (tone === "gold" ? "bg-[#C9A66B]/[0.12] text-[#E5B769]" : "bg-white/[0.05] text-white/60")
      }
    >
      <span className="font-semibold tabular-nums">{n}</span>
      <span>{label}</span>
    </span>
  );
}

/**
 * One named bucket inside the expanded view.
 *
 * ★ THE HEADING IS THE ACTION, NOT THE STATUS NAME. A Host scanning this is asking "what do I have
 * to do?", and "Needs a reply" answers that where "Question" only names a category. The buckets
 * are ordered by how much they demand — help, then questions, then people who have not answered,
 * then the ones that are already finished — so the top of the list is always the next thing to do.
 *
 * A settled person stays visible rather than disappearing, because a Host needs to see that they
 * dealt with someone, and because vanishing on tap reads as data loss.
 */
function Bucket({
  label,
  people,
  tone,
  fallback,
  t,
  locale,
  busyId,
  onHandle,
  openRecipientId,
  onToggleConversation,
  onConversationChanged,
}: {
  label: string;
  people: Responder[];
  tone: "urgent" | "quiet";
  fallback: string;
  t: Copy;
  locale: Locale;
  busyId: string | null;
  onHandle: ((r: Responder, handled: boolean) => void) | null;
  /** At most ONE conversation is open at a time, and it is named by ONE recipient id. */
  openRecipientId: string | null;
  onToggleConversation: (recipientId: string) => void;
  onConversationChanged: () => void;
}) {
  if (people.length === 0) return null;
  return (
    <div className="flex flex-col gap-2" data-testid="tracking-bucket" data-bucket={label}>
      <p
        className={
          "text-[0.72rem] font-medium uppercase tracking-[0.1em] " +
          (tone === "urgent" ? "text-[#E5B769]" : "text-white/55")
        }
      >
        {label}
      </p>
      {people.map((p) => {
        const settled = p.handledAt !== null;
        const conversationOpen = openRecipientId === p.recipientId;
        return (
          <div
            key={p.recipientId}
            className="flex flex-col gap-1"
            data-testid="tracking-person"
            data-recipient={p.recipientId}
            data-handled={settled ? "1" : "0"}
          >
            <div className="flex items-center justify-between gap-3">
              {/* A bound person whose provider name could not be read is still shown, never dropped. */}
              <span className="flex min-w-0 items-center gap-2">
                <span className={"truncate text-[0.88rem] leading-6 " + (settled ? "text-white/55" : "text-white/85")}>
                  {p.display ?? fallback}
                </span>
                {/*
                  ★ ONE PERSON'S COUNT, NEXT TO THAT PERSON. Never a total for the run: "3 new"
                  across an announcement would tell a Host nothing about whom to open, and merging
                  counts is one step from merging the messages behind them.
                */}
                <NewMessageBadge n={p.unreadCount} locale={locale} />
              </span>
              {onHandle ? (
                <button
                  type="button"
                  data-testid={settled ? "tracking-reopen" : "tracking-handle"}
                  disabled={busyId === p.recipientId}
                  onClick={() => onHandle(p, !settled)}
                  className={
                    "min-h-[2.25rem] shrink-0 rounded-lg px-3 text-[0.78rem] font-medium disabled:opacity-50 " +
                    (settled
                      ? "text-white/55 hover:text-white/70"
                      : "border border-[#C9A66B]/45 bg-[#C9A66B]/10 text-[#E5B769]")
                  }
                >
                  {settled ? t.reopen : t.markHandled}
                </button>
              ) : null}
            </div>

            {/*
              The question survives being handled: acting on it is not permission to erase it.
              It is hidden only while the conversation is open, where it is already the first
              message — the same text twice on one screen reads as two separate things said.
            */}
            {p.questionText && !conversationOpen ? (
              <span
                className={
                  "rounded-lg bg-white/[0.04] px-3 py-2 text-[0.82rem] leading-6 " +
                  (settled ? "text-white/55" : "text-white/70")
                }
                data-testid="tracking-person-question"
              >
                {p.questionText}
              </span>
            ) : null}

            {settled ? (
              <span className="text-[0.72rem] text-white/50" data-testid="tracking-person-handled">
                {t.handled}
              </span>
            ) : null}

            {/*
              ★ ONE PERSON, ONE CONVERSATION, OPENED ON PURPOSE.

              The control is per person and the panel is addressed by that person's recipient id, so
              there is no shape here in which two recipients' messages could appear together — and
              the route would refuse a recipient this Host does not own even if one arrived.

              It is offered for EVERY named person, including "No response yet": a Host who wants to
              ask somebody directly should not first have to make them answer a form. Opening one
              conversation closes the other, because reading two people at once on a phone is how a
              Host ends up replying to the wrong one.
            */}
            <button
              type="button"
              data-testid="tracking-conversation-toggle"
              data-recipient={p.recipientId}
              aria-expanded={conversationOpen}
              onClick={() => onToggleConversation(p.recipientId)}
              className="min-h-[2.25rem] self-start text-[0.78rem] font-medium text-white/60 hover:text-white/80"
            >
              {conversationOpen ? t.hideConversation : t.openConversation}
            </button>

            {conversationOpen ? (
              <TrackConversation
                recipientId={p.recipientId}
                locale={locale}
                counterpartName={p.display}
                onChanged={onConversationChanged}
              />
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

export default function TrackingSent({ locale, refreshKey, focusRequest, compact = false, onBack }: {
  locale: string;
  refreshKey?: number;
  focusRequest?: AnnouncementFocusRequest | null;
  compact?: boolean;
  onBack?: () => void;
}) {
  const t = COPY[locale === "ko" ? "ko" : "en"];
  const loc: Locale = locale === "ko" ? "ko" : "en";
  const [items, setItems] = useState<HostItem[] | null>(null);
  const targetId = focusRequest?.announcementId;
  const focused = Boolean(targetId && onBack);
  const focusKey = focusRequest ? `${targetId}:${focusRequest.occurrence}` : null;
  const cards = useRef(new Map<string, HTMLElement>());
  const appliedFocus = useRef<string | null>(null);
  /**
   * ★ FAILURES ARE NOT ALL THE SAME THING (device FAIL, 2026-09-02T21:36Z).
   *
   * This shipped collapsing every non-200 into "Couldn't load what you're tracking.", and the
   * Founder hit it on a live iPhone. MEASURED: the session was valid (`/auth/v1/user` returned
   * 200) and ZERO reads reached the announcement tables — because the route answered
   * `403 consent_required` from `requireConsentedUser`, before `listHostAnnouncements` ran.
   * hc had no `arena_profiles` row, so `consentSatisfied(undefined)` was false.
   *
   * That gate is gone from this route — Arena learner consent was never the right authority for a
   * Host reading back their own run, and the route now asks for Track capability instead. What
   * survives from that episode is the lesson, not the workaround: a stale token is re-read exactly
   * once, and every other failure is the honest error rather than a retry that cannot help.
   */
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  /** Which run is expanded. One at a time: Today is a glance, not a console. */
  const [openId, setOpenId] = useState<string | null>(null);
  // Today reselect and mutation rereads supersede every earlier snapshot, including failures.
  const readGeneration = useRef(0);
  const load = useCallback(async () => {
    const generation = ++readGeneration.current;
    /**
     * One request, and at most ONE retry after re-reading the session.
     *
     * The retry exists for a token that rotated between mount and fetch, not as a loop: Supabase
     * refreshes access tokens, and the Teams transport reads the current one through a getter, so
     * re-reading the session is what makes a second attempt different from the first. A captured
     * token would make the retry identical to the request that just failed.
     */
    const attempt = async (past = false): Promise<Response | null> => {
      try {
        return await fetch(`/api/bty/announcements/host${past ? "?scope=past" : ""}`, { credentials: "include", cache: "no-store" });
      } catch {
        return null;
      }
    };

    let res = await attempt();
    if (generation !== readGeneration.current) return;

    if (res?.status === 401) {
      // Ask the client for the CURRENT session — this is what refreshes a rotated token — then
      // try exactly once more. No polling, no reload, and never setSession.
      try {
        // `supabase` is null when the browser client is not configured; the retry still runs and
        // its own 401 becomes the honest error rather than a crash.
        await supabase?.auth.getSession();
      } catch {
        /* A session we cannot read is handled by the retry's own result. */
      }
      if (generation !== readGeneration.current) return;
      res = await attempt();
    }
    if (generation !== readGeneration.current) return;

    if (!res) {
      setState("error");
      return;
    }

    // A 403 here means the person does not hold Track capability, which is not a state this lane
    // explains — someone who has never tracked anything has nothing to be told about tracking.
    // It falls through to the same quiet error as any other refusal.
    if (!res.ok) {
      setState("error");
      return;
    }

    const d = (await res.json().catch(() => null)) as { ok?: boolean; items?: HostItem[] } | null;
    if (generation !== readGeneration.current) return;
    if (d?.ok !== true || !Array.isArray(d.items)) {
      setState("error");
      return;
    }
    const visible = [...d.items];
    if (targetId && !visible.some(it => it.id === targetId)) {
      const past = await attempt(true);
      const history = past?.ok ? await past.json().catch(() => null) as { ok?: boolean; items?: HostItem[] } | null : null;
      if (generation !== readGeneration.current) return;
      if (history?.ok !== true || !Array.isArray(history.items)) { setState("error"); return; }
      const target = history.items.find(it => it.id === targetId);
      if (target) visible.push(target);
    }
    setItems(visible);
    setState("ready");
  }, [targetId]);

  /** The person whose Handled write is in flight. Scoped to one row, never a screen-level spinner. */
  const [busyId, setBusyId] = useState<string | null>(null);

  /**
   * WHICH ONE PERSON'S CONVERSATION IS OPEN. A single id, across every run and every bucket, so two
   * people's messages can never be on screen together — and closing is what happens when another is
   * opened, not something the Host has to remember to do.
   */
  const [openRecipientId, setOpenRecipientId] = useState<string | null>(null);
  /** ONE run may be swiped open at a time. */
  const [swipeOpenId, setSwipeOpenId] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{ itemId: string; message: string } | null>(null);

  /**
   * Remove one run from THIS Host's Today.
   *
   * ★ PERSONAL, AND ONLY PERSONAL. The dismissal is keyed by the caller's own id, so a Host tidying
   * their Tracking surface changes nothing about what any recipient sees on theirs — there is no
   * address at which to write somebody else's dismissal. It deletes no announcement, no recipient
   * row, no message, no receipt and no handled state.
   */
  const removeRun = useCallback(
    async (announcementId: string) => {
      setActionError(null);
      setRemoving(announcementId);
      try {
        const res = await fetch("/api/me/today/dismiss", {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ itemKind: "track_host", itemId: announcementId }),
        });
        const result = await res.json().catch(() => null) as { ok?: boolean } | null;
        if (!res.ok || result?.ok !== true) {
          setActionError({ itemId: announcementId, message: t.removeFailed });
          return;
        }
        setSwipeOpenId(null);
        await load();
      } catch {
        setActionError({ itemId: announcementId, message: t.removeFailed });
      } finally {
        setRemoving(null);
      }
    },
    [load, t.removeFailed],
  );
  const toggleConversation = useCallback(
    (recipientId: string) => setOpenRecipientId((cur) => (cur === recipientId ? null : recipientId)),
    [],
  );

  /**
   * Settle (or re-open) one person's follow-up.
   *
   * Nothing is shown as done before the server says so — the row is re-read from the owner-scoped
   * route afterwards, so what the Host sees is what is stored. Ownership is re-verified in the
   * database on every call; this component's possession of a recipient id grants nothing.
   */
  const handle = useCallback(
    async (r: Responder, handled: boolean) => {
      setActionError(null);
      setBusyId(r.recipientId);
      try {
        const res = await fetch(
          `/api/bty/announcements/recipients/${encodeURIComponent(r.recipientId)}/handle`,
          {
            method: "POST",
            credentials: "include",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ handled }),
          },
        );
        const result = await res.json().catch(() => null) as { ok?: boolean } | null;
        if (!res.ok || result?.ok !== true) {
          setActionError({ itemId: r.recipientId, message: t.handleFailed });
          return;
        }
        await load();
      } catch {
        setActionError({ itemId: r.recipientId, message: t.handleFailed });
      } finally {
        setBusyId(null);
      }
    },
    [load, t.handleFailed],
  );


  /*
    Re-read on mount, when Today is re-entered, or when an exact Track notification is opened.
    A separate coalesced resume listener below refreshes replies when the person returns to BTY;
    there is no timer or realtime subscription.
  */
  useEffect(() => {
    void load();
    return () => { readGeneration.current++; };
  }, [load, refreshKey, focusRequest?.occurrence]);

  useEffect(() => {
    if (!focusKey || appliedFocus.current === focusKey || state !== "ready" || !targetId) return;
    const card = cards.current.get(targetId);
    if (!card) return;
    appliedFocus.current = focusKey;
    setOpenId(targetId);
    card.focus({ preventScroll: true });
    if (!focused) card.scrollIntoView?.({ block: "center", behavior: "smooth" });
  }, [focusKey, items, state, targetId, focused]);

  useEffect(() => {
    // One reread on a real return to BTY, with paired focus/visibility events coalesced.
    let lastRead = Date.now();
    const resume = () => {
      if (document.visibilityState === "hidden" || Date.now() - lastRead < 1500) return;
      lastRead = Date.now();
      void load();
    };
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [load]);

  const back = focused ? (
    <button
      type="button"
      onClick={onBack}
      aria-label={loc === "ko" ? "Today로 돌아가기" : "Back to Today"}
      className="flex min-h-11 items-center gap-2 self-start px-1 text-sm text-white/80 hover:text-white"
    >
      <span aria-hidden>‹</span> Today
    </button>
  ) : null;

  if (state === "error") {
    return (
      <section className="flex flex-col gap-2" data-testid="tracking-sent-error">
        {back}
        <h2 className="text-xs font-medium uppercase tracking-[0.14em] text-white/55">{t.title}</h2>
        <p className="text-[0.8rem] text-white/60">{t.error}</p>
        <button
          type="button"
          onClick={() => void load()}
          className="self-start rounded-lg border border-white/[0.12] px-3 py-1.5 text-xs text-white/70"
        >
          {t.retry}
        </button>
      </section>
    );
  }

  // Nothing tracked is not a state worth a card — the lane simply is not there.
  if (state === "loading" || !items) {
    return focused ? (
      <section className="flex flex-col gap-2" data-testid="tracking-sent-loading">
        {back}
        <p role="status" className="text-sm text-white/65">{loc === "ko" ? "요청을 불러오는 중…" : "Loading request…"}</p>
      </section>
    ) : null;
  }
  if (items.length === 0 && !targetId) return null;

  const list = (
    <>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-xs font-medium uppercase tracking-[0.14em] text-white/55">{t.title}</h2>
        <button type="button" className="min-h-11 text-xs text-white/65" onClick={() => void load()}>{loc === "ko" ? "응답 새로고침" : "Refresh responses"}</button>
      </div>
      {targetId && !items.some(it => it.id === targetId) ? <p role="status" data-testid="tracking-unavailable">
        {loc === "ko" ? "이 Track을 열 수 없습니다. 계정과 요청을 확인해 주세요." : "This Track isn't available for this account."}
      </p> : null}
      {(focused ? items.filter(it => it.id === targetId) : items).map((it) => {
        const f = it.funnel;
        const r = it.responders;
        // Only BOUND people can be named; an unactivated recipient is a count, never a row.
        const namedCount =
          r.acknowledged.length + r.question.length + r.needHelp.length + r.noResponse.length;
        const expanded = openId === it.id && (!focused || !it.trackingMode);
        /*
          ★ ONE CANONICAL ANSWER, AND A BLOCKED RUN STILL OPENS.

          `needsAttention` remains the single authority for "is anybody waiting on me"; this reads
          it rather than re-deriving it. The blocker only says WHICH kind of waiting, so the tray
          can name the next step instead of the row silently refusing to move.
        */
        const everyone = [...r.needHelp, ...r.question, ...r.noResponse, ...r.acknowledged];
        const act = hostTodayAction({ responders: everyone });
        /** The person to open when the blocker is an unread reply — the one who actually spoke. */
        const waiting = everyone.find((p) => p.unreadCount > 0) ?? everyone.find((p) => p.needsAttention);
        const trayAction: TodaySwipeTrayAction | null = act.removable
          ? { label: t.remove, tone: "destructive", onCommit: () => void removeRun(it.id) }
          : act.blocker === "unread"
            ? {
                label: t.readReply,
                tone: "guidance",
                // Opens THAT recipient's conversation. Reading is not resolving: nothing is marked
                // handled here, and the receipt is written by opening the thread, as always.
                onCommit: () => {
                  setOpenId(it.id);
                  if (waiting) setOpenRecipientId(waiting.recipientId);
                  setSwipeOpenId(null);
                },
              }
            : {
                label: t.handleFirst,
                tone: "guidance",
                /*
                  Expands the run's own responses, where the existing Mark handled control lives.
                  It does NOT mark anything handled — a swipe must never settle somebody's question
                  on their behalf.
                */
                onCommit: () => {
                  setOpenId(it.id);
                  setSwipeOpenId(null);
                },
              };
        return (
          <TodaySwipeAction
            key={it.id}
            action={trayAction}
            open={swipeOpenId === it.id}
            onOpenChange={(o: boolean) => setSwipeOpenId(o ? it.id : null)}
            busy={removing === it.id}
          >
          <article
            ref={node => { if (node) cards.current.set(it.id, node); else cards.current.delete(it.id); }}
            tabIndex={-1}
            data-focused={it.id === targetId ? "1" : "0"}
            data-testid="tracking-item"
            data-announcement={it.id}
            data-status={it.status}
            data-removable={act.removable ? "1" : "0"}
            data-blocker={act.blocker ?? ""}
            className="flex flex-col gap-3 rounded-2xl border border-white/[0.08] bg-white/[0.03] px-4 py-4"
          >
            {/* The Host's own words first: it is what they wrote and what they will recognise. */}
            {focused ? (
              <h1 className="whitespace-pre-wrap break-words text-2xl font-semibold leading-tight text-white" data-testid="tracking-framing">
                {it.hostFraming}
              </h1>
            ) : (
              <p className="text-[0.95rem] leading-6 text-white/85" data-testid="tracking-framing">
                {it.hostFraming}
              </p>
            )}

            {it.sharedSourceText ? <section aria-label={loc === "ko" ? "선택한 원본 메시지" : "Selected original message"}>
              <h4 className="text-xs text-white/60">{loc === "ko" ? "선택한 원본 메시지" : "Selected original message"}</h4>
              <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-6 text-white/75" data-testid="tracking-shared-source">{it.sharedSourceText}</p>
            </section> : it.previewText ? (
              <p
                className="border-l-2 border-white/15 pl-3 text-[0.82rem] leading-6 text-white/60"
                data-testid="tracking-preview"
              >
                {it.previewText}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.78rem] text-white/55">
              <span data-testid="tracking-when">{whenLabel(it.createdAt, loc)}</span>
              {!it.trackingMode ? <>
                <span aria-hidden>·</span>
                <span data-testid="tracking-sent-to">{t.sentTo(f.announcedTo)}</span>
              </> : null}
              {it.status === "closed" ? (
                <>
                  <span aria-hidden>·</span>
                  <span data-testid="tracking-closed">{t.closed}</span>
                </>
              ) : null}
            </div>

            {it.tracking && it.audience ? <AnnouncementTrackingSummary counts={it.tracking} audience={it.audience} locale={loc} focusKey={it.id === targetId ? focusKey : null} readOnly={it.status === "closed"} onChanged={load} /> : null}
            {/* Legacy conversation outcomes retain their original semantics. */}
            {!it.trackingMode ? <div className="flex flex-wrap gap-1.5" data-testid="tracking-funnel">
              <Count n={f.gotIt} label={t.gotIt} tone="gold" />
              <Count n={f.question} label={t.question} tone="gold" />
              <Count n={f.needHelp} label={t.needHelp} tone="gold" />
              <Count n={f.noResponse} label={t.noResponse} tone="quiet" />
            </div> : null}

            {/*
              NOT SILENCE. Someone who has never opened BTY cannot answer, and counting them under
              "No response yet" would tell the Host they were ignored. The People Picker submits
              object ids only, so BTY has no name for these people and invents none — the count is
              the honest thing to say.
            */}
            {!it.trackingMode && f.notYetActivated > 0 ? (
              <p className="text-[0.8rem] leading-5 text-white/60" data-testid="tracking-waiting">
                {t.notOpened(f.notYetActivated)}
              </p>
            ) : null}

            {/*
              ★ NAMES LIVE BEHIND ONE TAP, NOT IN THE RESTING CARD.

              A Host glancing at Today needs "did it land?", and the counts answer that in one
              line. "Who do I chase?" is a different, deliberate question — putting every name and
              status into the resting card would turn a glance into an admin table, on a phone.
              The control is only rendered when there is somebody to name.
            */}
            {!it.trackingMode && namedCount > 0 ? (
              <button
                type="button"
                data-testid="tracking-toggle"
                aria-expanded={expanded}
                onClick={() => setOpenId(expanded ? null : it.id)}
                className="self-start text-[0.8rem] font-medium text-white/60 hover:text-white/80"
              >
                {expanded ? t.hideResponses : t.viewResponses}
              </button>
            ) : null}

            {expanded ? (
              <div className="flex flex-col gap-3 border-t border-white/[0.08] pt-3" data-testid="tracking-responses">
                {/*
                  ORDERED BY WHAT THEY DEMAND: help, then questions, then silence, then the
                  finished. Within the two actionable buckets the still-open people come first,
                  so a Host never has to read past settled rows to find the next thing to do.
                */}
                <Bucket label={t.needsHelp} people={openFirst(r.needHelp)} tone="urgent" fallback={t.someone}
                  t={t} locale={loc} busyId={busyId} onHandle={handle}
                  openRecipientId={openRecipientId} onToggleConversation={toggleConversation} onConversationChanged={load} />
                <Bucket label={t.needsReply} people={openFirst(r.question)} tone="urgent" fallback={t.someone}
                  t={t} locale={loc} busyId={busyId} onHandle={handle}
                  openRecipientId={openRecipientId} onToggleConversation={toggleConversation} onConversationChanged={load} />
                <Bucket label={t.noResponse} people={openFirst(r.noResponse)} tone="quiet" fallback={t.someone}
                  t={t} locale={loc} busyId={busyId} onHandle={null}
                  openRecipientId={openRecipientId} onToggleConversation={toggleConversation} onConversationChanged={load} />
                {/* "Got it" is already an ending; there is nothing for a Host to settle. */}
                <Bucket label={t.gotIt} people={openFirst(r.acknowledged)} tone="quiet" fallback={t.someone}
                  t={t} locale={loc} busyId={busyId} onHandle={null}
                  openRecipientId={openRecipientId} onToggleConversation={toggleConversation} onConversationChanged={load} />
              </div>
            ) : null}

            {it.sourceUrl ? (
              <button
                type="button"
                data-testid="tracking-source-link"
                data-source-url={it.sourceUrl}
                onClick={() => {
                  setActionError(null);
                  void openSourceLink(it.sourceUrl).then(ok => {
                    if (!ok) setActionError({ itemId: it.id, message: t.openFailed });
                  }).catch(() => setActionError({ itemId: it.id, message: t.openFailed }));
                }}
                className="min-h-[44px] self-start text-left text-[0.8rem] font-medium text-[#C9A66B]"
              >
                {t.openInTeams}
              </button>
            ) : null}

            {actionError && (actionError.itemId === it.id || everyone.some(p => p.recipientId === actionError.itemId)) ? (
              <p role="alert" className="text-[0.8rem] text-white/70" data-testid="tracking-action-error">{actionError.message}</p>
            ) : null}

            {/*
              A funnel that does not account for every recipient is a bug the Host must not be
              shown as fact. Rendering nothing is honest; rendering a wrong total is not.
            */}
            {!funnelIsComplete(f) ? (
              <p className="sr-only" data-testid="tracking-funnel-incomplete">
                counts unavailable
              </p>
            ) : null}
            {/* The gesture is never the only path — a real focusable control does the same thing. */}
            {trayAction ? (
              <button
                type="button"
                data-testid="tracking-remove"
                data-tone={trayAction.tone}
                disabled={removing === it.id}
                onClick={trayAction.onCommit}
                /*
                  ★ REACHABLE, BUT NOT PRESENT AT REST. A visible Remove on every settled card turns
                  a tidy-up affordance into standing furniture, and the swipe tray is the intended
                  surface. `sr-only` keeps it in the accessibility tree and in tab order for anyone
                  without touch; `focus:not-sr-only` brings it into view the moment it is focused,
                  so a keyboard user can see what they are about to press.

                  `absolute` while focused, so revealing it shifts no layout on the card below.
                */
                className="sr-only focus:not-sr-only focus:absolute focus:right-3 focus:z-10 focus:inline-flex focus:min-h-[2.75rem] focus:items-center focus:rounded-lg focus:bg-[#B3261E] focus:px-3 focus:text-[0.78rem] focus:font-semibold focus:text-white disabled:opacity-50"
              >
                {trayAction.label}
              </button>
            ) : null}
          </article>
          </TodaySwipeAction>
        );
      })}
    </>
  );

  if (compact && !targetId) {
    const waiting = items.filter(it => {
      if (it.status !== "active") return false;
      if (it.trackingMode) return (it.tracking?.remaining ?? 0) > 0;
      return funnelIsComplete(it.funnel) && it.funnel.noResponse + it.funnel.notYetActivated > 0;
    });
    const count = waiting.length || items.length;
    const oneWaiting = waiting.length === 1 ? waiting[0] : null;
    const tracking = oneWaiting?.tracking;
    const confirmed = oneWaiting?.trackingMode === "acknowledgment";
    const progress = tracking ? (
      loc === "ko"
        ? `${tracking.targeted}명 중 ${tracking.targeted - tracking.remaining}명 ${confirmed ? "확인" : "답변"}`
        : `${tracking.targeted - tracking.remaining} of ${tracking.targeted} ${confirmed ? "confirmed" : "replied"}`
    ) : null;
    const countLabel = loc === "ko" ? `${count}건` : `${count} ${count === 1 ? "request" : "requests"}`;
    return (
      <details className="group/sent border-b border-white/10" data-testid="tracking-sent">
        <summary className="flex min-h-16 cursor-pointer list-none items-center justify-between gap-3 py-3 text-left [&::-webkit-details-marker]:hidden">
          <span className="flex min-w-0 flex-col gap-1">
            <span className="text-base font-semibold text-white/90">
              {waiting.length > 0
                ? (loc === "ko" ? "답변 기다리는 요청" : "Waiting for replies")
                : (loc === "ko" ? "보낸 요청" : "Sent requests")}
            </span>
            <span className="text-sm text-white/65">{progress ? `${countLabel} · ${progress}` : countLabel}</span>
          </span>
          <span aria-hidden className="shrink-0 text-xl text-white/65 group-open/sent:rotate-90">›</span>
        </summary>
        <div className="flex flex-col gap-3 pb-3">{list}</div>
      </details>
    );
  }

  return (
    <section className="flex flex-col gap-3" data-testid="tracking-sent">
      {back}
      {list}
    </section>
  );
}
