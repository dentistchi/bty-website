"use client";

import { AnnouncementEvidenceCard } from "./AnnouncementEvidenceCard";
import { isTrackingMode, type TrackingEvidence } from "@/domain/announcement/trackingEvidence";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AnnouncementFocusRequest } from "@/domain/teams/announcementTarget";
import { supabase } from "@/lib/supabase";
import type { AnnouncementResponse } from "@/domain/announcement/trackedAnnouncement";
import TrackConversation, { NewMessageBadge } from "./TrackConversation";
import TodaySwipeAction, { type TodaySwipeTrayAction } from "./TodaySwipeAction";
import { recipientTodayAction } from "@/domain/daily/todayDismissal";

/**
 * Today → Needs your response. Slice A1.
 *
 * ITS OWN LANE, DELIBERATELY. This is not Required Learning, not Practice, not Apply this week and
 * not Saved for later, and it must not borrow any of their language. Someone chose to ask YOU
 * something and is waiting — that is a different obligation from a training you were assigned and
 * from a thing you chose not to lose, and collapsing them would make all three mean less.
 *
 * New Track requests show the message snapshot the sender explicitly shared, alongside their note.
 * Older requests retain their source link. Capture previews and metadata are never used as fallback
 * recipient content. Teams applies its access rules when the original source link is opened.
 *
 * THREE VISIBLE BUTTONS. No swipe, no dropdown, no confirmation dialog: a hidden gesture must never
 * be the only way to do a required thing, and the choices are the whole interaction. Answering is
 * WRITE-ONCE, so the controls go away once a response is settled — there is no undo in V1 and the
 * surface must not imply one.
 */

type Item = Partial<TrackingEvidence> & {
  announcementId: string;
  /** THIS person's own row — the address of their own private conversation, and nobody else's. */
  recipientId: string;
  hostFraming: string;
  sharedSourceText?: string | null;
  responseText?: string | null;
  hostDisplay: string | null;
  sourceUrl: string | null;
  response: AnnouncementResponse | null;
  respondedAt: string | null;
  /** Messages from the Host this person has not opened. Their own replies never count. */
  unreadCount: number;
  messageCount: number;
  /**
   * `false` once the Host's account has been deleted. The Track is then HISTORICAL: everything
   * already said stays readable, and nothing new may be written. Optional so an older caller that
   * does not send it keeps the ordinary behaviour rather than turning every card read-only.
   */
  hostAvailable?: boolean;
  status?: "active" | "closed";
};

type Locale = "en" | "ko";

function requestAction(item: Item) {
  return recipientTodayAction({
    response: item.response,
    unreadCount: item.unreadCount,
    hostAvailable: item.status === "closed" ? false : item.hostAvailable,
    trackingEvidence: isTrackingMode(item.trackingMode) ? {
      trackingMode: item.trackingMode,
      openedAt: item.openedAt ?? null,
      acknowledgedAt: item.acknowledgedAt ?? null,
      responseSubmittedAt: item.responseSubmittedAt ?? null,
    } : undefined,
  });
}

const COPY = {
  en: {
    title: "Needs your response",
    openInTeams: "Open in Teams",
    gotIt: "Got it",
    question: "I have a question",
    help: "I need help applying this",
    questionPrompt: "What would you like clarified?",
    questionSend: "Send",
    answeredGotIt: "You said: Got it",
    openConversation: "Open conversation",
    remove: "Remove",
    removed: "Removed from Today",
    readReply: "Read reply",
    respondFirst: "Respond first",
    hideConversation: "Hide conversation",
    newCount: (n: number) => ` · ${n} new`,
    answeredQuestion: "You asked a question",
    answeredHelp: "You asked for help",
    failed: "Couldn't save that.",
    loadFailed: "Couldn't load what needs your response.",
    retry: "Retry",
    hostGone: "Host account removed. This Track is read-only.",
  },
  ko: {
    title: "답변이 필요합니다",
    openInTeams: "Teams에서 열기",
    gotIt: "확인했습니다",
    question: "질문이 있습니다",
    help: "적용에 도움이 필요합니다",
    questionPrompt: "무엇을 명확히 하고 싶으신가요?",
    questionSend: "보내기",
    answeredGotIt: "답변: 확인했습니다",
    openConversation: "대화 열기",
    remove: "치우기",
    removed: "오늘에서 치웠습니다",
    readReply: "답장 확인",
    respondFirst: "먼저 답하기",
    hideConversation: "대화 접기",
    newCount: (n: number) => ` · 새 메시지 ${n}개`,
    answeredQuestion: "질문을 남기셨습니다",
    answeredHelp: "도움을 요청하셨습니다",
    failed: "저장하지 못했습니다.",
    loadFailed: "답변이 필요한 항목을 불러오지 못했습니다.",
    retry: "다시 시도",
    hostGone: "Host 계정이 삭제되어 이 Track은 기록으로만 남아 있습니다.",
  },
} as const;

export default function NeedsYourResponse({ locale, refreshKey, focusRequest, onOpenItems, onOpenRequest, onBack }: {
  locale: Locale; refreshKey?: number; focusRequest?: AnnouncementFocusRequest | null;
  onOpenItems?: (items: TrackingEvidence[] | null) => void;
  onOpenRequest?: (announcementId: string) => void;
  onBack?: () => void;
}) {
  const t = COPY[locale];
  const [items, setItems] = useState<Item[] | null>(null);
  const readGeneration = useRef(0);
  const cards = useRef(new Map<string, HTMLElement>());
  const appliedFocus = useRef<string | null>(null);
  const focusKey = focusRequest ? `${focusRequest.announcementId}:${focusRequest.occurrence}` : null;
  const targetId = focusRequest?.announcementId;
  const focused = Boolean(targetId && onBack);
  /**
   * ★ AN EMPTY LIST AND A FAILED REQUEST ARE NOT THE SAME THING (2026-09-02).
   *
   * This mapped EVERY failure to `setItems([])`, which renders nothing — so when the route was
   * refusing `403 consent_required` for a Teams-first person, this lane simply was not there and
   * the fault was invisible. Only the Host lane, which showed an error, revealed it.
   *
   * A question someone is waiting on must not disappear because a request failed.
   */
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [asking, setAsking] = useState<string | null>(null);
  const [questionText, setQuestionText] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  /**
   * WHICH CONVERSATIONS ARE OPEN — an override map, not the state itself.
   *
   * The DEFAULT is derived per card (`unreadCount > 0` auto-expands), so a person who has something
   * waiting never has to discover a control to reach it. This map only records a DELIBERATE toggle,
   * which is why it is keyed and sparse rather than initialised from the list: a later refresh that
   * changes the unread count must not silently re-collapse something the person opened by hand.
   */
  const [convoOverride, setConvoOverride] = useState<Record<string, boolean>>({});
  /** ONE card may be open at a time — there is a single slot, so two cannot be. */
  const [swipeOpenId, setSwipeOpenId] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  const [failed, setFailed] = useState<string | null>(null);

  const load = useCallback(async () => {
    const generation = ++readGeneration.current;
    /** One request, and at most ONE retry after re-reading the session for a rotated token. */
    const attempt = async (past = false): Promise<Response | null> => {
      try {
        return await fetch(`/api/bty/announcements/mine${past ? "?scope=past" : ""}`, { credentials: "include", cache: "no-store" });
      } catch {
        return null;
      }
    };

    let res = await attempt();
    if (res?.status === 401) {
      try {
        await supabase?.auth.getSession();
      } catch {
        /* Handled by the retry's own result. */
      }
      res = await attempt();
    }

    if (generation !== readGeneration.current) return;
    if (!res || !res.ok) {
      onOpenItems?.(null);
      setLoadState("error");
      return;
    }

    const d = (await res.json().catch(() => null)) as { items?: Item[] } | null;
    if (generation !== readGeneration.current) return;
    if (!Array.isArray(d?.items)) { setLoadState("error"); onOpenItems?.(null); return; }
    const visible = [...d.items];
    // A notification remains useful after completion. Only the requested record from this person's
    // owned history is added; the rest of Past never becomes part of Today.
    if (targetId && !visible.some(it => it.announcementId === targetId)) {
      const past = await attempt(true);
      const history = past?.ok ? await past.json().catch(() => null) as { items?: Item[] } | null : null;
      if (generation !== readGeneration.current) return;
      if (!Array.isArray(history?.items)) { setLoadState("error"); onOpenItems?.(null); return; }
      const target = history.items.find(it => it.announcementId === targetId);
      if (target) visible.push(target);
    }
    setItems(visible);
    onOpenItems?.(d.items.filter(it => isTrackingMode(it.trackingMode) && it.status !== "closed" && it.hostAvailable !== false).map(it => ({ trackingMode: it.trackingMode!, openedAt: it.openedAt ?? null, acknowledgedAt: it.acknowledgedAt ?? null, responseSubmittedAt: it.responseSubmittedAt ?? null })));
    setLoadState("ready");
  }, [onOpenItems, targetId]);

  /*
    Re-read on mount, Today re-entry and each exact notification request. No polling or realtime
    subscription; all reads keep the same authenticated owner scope.
  */
  useEffect(() => {
    void load();
    return () => { readGeneration.current++; };
  }, [load, refreshKey, focusRequest?.occurrence]);

  useEffect(() => {
    if (!focusKey || appliedFocus.current === focusKey || loadState !== "ready" || !targetId) return;
    const card = cards.current.get(targetId);
    if (!card) return;
    appliedFocus.current = focusKey;
    card.focus({ preventScroll: true });
    card.scrollIntoView?.({ block: "center", behavior: "smooth" });
  }, [focusKey, items, loadState, targetId]);

  const respond = useCallback(
    async (id: string, response: AnnouncementResponse, text?: string) => {
      setBusy(id);
      setFailed(null);
      try {
        const res = await fetch(`/api/bty/announcements/${encodeURIComponent(id)}/respond`, {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ response, questionText: text ?? null }),
        });
        if (!res.ok) {
          // Say so rather than looking inert; nothing is optimistically shown as saved.
          setFailed(id);
          return;
        }
        setAsking(null);
        setQuestionText("");
        await load();
      } catch {
        setFailed(id);
      } finally {
        setBusy(null);
      }
    },
    [load],
  );

  /**
   * Remove one card from THIS person's Today.
   *
   * ★ IT HIDES, IT DELETES NOTHING. The endpoint writes one row to a dismissal table that has no
   * foreign key to the announcement, the recipient row, the conversation, the receipts or the
   * handled state — none of which this call can reach. The Host's own Today is untouched: a
   * dismissal is keyed by the caller's own id and there is no address for anybody else's.
   *
   * Nothing is optimistically hidden. The list is re-read from the owner-scoped route afterwards,
   * so what disappears is what the server actually stored.
   */
  const removeFromToday = useCallback(
    async (recipientId: string) => {
      setRemoving(recipientId);
      try {
        const res = await fetch("/api/me/today/dismiss", {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ itemKind: "track_recipient", itemId: recipientId }),
        });
        if (res.ok) {
          setSwipeOpenId(null);
          await load();
        }
      } catch {
        /* Left visibly present: a card wrongly shown is noise, a card wrongly hidden is a message lost. */
      } finally {
        setRemoving(null);
      }
    },
    [load],
  );

  const back = focused ? <button type="button" onClick={onBack}
    className="min-h-11 self-start text-sm font-medium text-white/80 hover:text-white">
    <span aria-hidden="true">← </span>{locale === "ko" ? "오늘" : "Today"}
  </button> : null;

  if (loadState === "error") {
    return (
      <section className="flex flex-col gap-2" data-testid="needs-your-response-error">
        {back}
        <h2 className="text-xs font-medium uppercase tracking-[0.14em] text-white/55">{t.title}</h2>
        <p className="text-[0.8rem] text-white/60">{t.loadFailed}</p>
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

  // Nothing to answer is not a state worth a card — the lane simply is not there.
  if (loadState === "loading" || !items) {
    return focused ? <section className="mx-auto flex w-full max-w-2xl flex-col gap-3" aria-busy="true">
      {back}
      <p role="status" className="text-sm text-white/65">{locale === "ko" ? "요청을 불러오고 있습니다…" : "Loading request…"}</p>
    </section> : null;
  }
  if (items.length === 0 && !targetId) return null;

  const selected = focused ? items.find(item => item.announcementId === targetId) : undefined;
  const pendingCount = items.filter(item => !requestAction(item).removable).length;
  const featuredId = onOpenRequest ? items.find(item => isTrackingMode(item.trackingMode) && requestAction(item).blocker === "needs_response")?.announcementId : undefined;
  const visibleItems = focused ? (selected ? [selected] : []) : onOpenRequest ? [...items].sort((a, b) => {
    const featuredFirst = Number(b.announcementId === featuredId) - Number(a.announcementId === featuredId);
    return featuredFirst || Number(requestAction(a).removable) - Number(requestAction(b).removable);
  }) : items;

  return (
    <section className={focused ? "mx-auto flex w-full max-w-2xl flex-col gap-3" : "flex flex-col gap-3"} data-testid="needs-your-response">
      {focused ? (selected && isTrackingMode(selected.trackingMode) ? null : back) : (
        <h2 className={onOpenRequest ? "text-base font-semibold text-white/80" : "text-xs font-medium uppercase tracking-[0.14em] text-white/55"}>
          {onOpenRequest ? (pendingCount > 0
            ? (locale === "ko" ? `내가 할 일 ${pendingCount}` : `${pendingCount} ${pendingCount === 1 ? "request needs" : "requests need"} you`)
            : (locale === "ko" ? "받은 요청" : "Received requests"))
            : items.some(it => isTrackingMode(it.trackingMode)) ? (locale === "ko" ? "공지" : "Announcements") : t.title}
        </h2>
      )}

      {targetId && !items.some(it => it.announcementId === targetId) ? <p role="status" data-testid="announcement-unavailable">
        {locale === "ko" ? "이 요청을 열 수 없습니다. 계정과 요청을 확인해 주세요." : "This request isn't available for this account."}
      </p> : null}
      {visibleItems.map((it) => {
        if (isTrackingMode(it.trackingMode)) {
          const evidence = { trackingMode: it.trackingMode, openedAt: it.openedAt ?? null,
            acknowledgedAt: it.acknowledgedAt ?? null, responseSubmittedAt: it.responseSubmittedAt ?? null };
          const action = recipientTodayAction({ response: it.response, unreadCount: it.unreadCount,
            hostAvailable: it.hostAvailable, trackingEvidence: evidence });
          return <div key={it.announcementId} className="flex flex-col gap-1" data-testid="announcement-request">
            <AnnouncementEvidenceCard item={{ ...it, ...evidence }} locale={locale} onChanged={load}
              focusKey={it.announcementId === targetId ? focusKey : null}
              onOpen={!focused && onOpenRequest ? () => onOpenRequest(it.announcementId) : undefined}
              onBack={focused ? onBack : undefined}
              featured={it.announcementId === featuredId} />
            {!focused && action.removable ? <button type="button" disabled={removing === it.recipientId}
              data-testid="announcement-remove" className="min-h-11 self-end px-2 text-xs text-white/55 hover:text-white/80 disabled:opacity-50"
              onClick={() => void removeFromToday(it.recipientId)}>
              {locale === "ko" ? "오늘에서 치우기" : "Remove from Today"}
            </button> : null}
          </div>;
        }
        const answered = it.response !== null;
        /*
          ★ NO HOST, NO NEW WORDS — AND THE SURFACE SAYS SO BEFORE ANYBODY TRIES.

          The database refuses both write paths with `host_unavailable`, and that refusal stays the
          authority. This only stops offering a control that would now fail: letting somebody type
          an answer and then telling them it could not be sent is a worse way to learn the same
          fact. Reading is untouched — a reply the Host wrote before the account was deleted was
          really sent to this person.
        */
        const hostGone = it.hostAvailable === false;
        /*
          ★ A QUESTION OR A REQUEST FOR HELP IS NEVER FINISHED BY THE FIRST TAP.

          Those two responses are the START of something, so their conversation is always reachable
          — even with zero messages, where HELP_NEEDED correctly opens on an empty thread and the
          person writes the first free-text follow-up themselves. Nothing is fabricated for them.

          ACKNOWLEDGED is an ENDING. It gets a conversation only once one actually exists, i.e. the
          Host wrote to them.
        */
        const continuable = it.response === "QUESTION" || it.response === "HELP_NEEDED";
        /*
          A historical Track still OPENS its conversation when one exists — the words are readable.
          What it never does is offer to START one, because there is nobody at the other end.
        */
        const canConverse = hostGone ? it.messageCount > 0 : continuable || it.messageCount > 0;
        // Unread AUTO-EXPANDS. A deliberate toggle wins over that default, in both directions.
        const convoOpen = convoOverride[it.recipientId] ?? it.unreadCount > 0;
        /*
          ★ ONE CANONICAL ANSWER, AND THE SWIPE ALWAYS SAYS SOMETHING.

          Eligibility is unchanged and unwidened — answered, and nothing waiting to be read. What
          changed is that a card which CANNOT be removed no longer refuses to move. It opens and
          names the thing standing in the way, because "I swiped and nothing happened" is
          indistinguishable from a broken app.

          Every branch here is driven by `recipientTodayAction`; this component derives no
          eligibility of its own, so it cannot drift from the rule the server enforces.
        */
        const act = recipientTodayAction({
          response: it.response,
          unreadCount: it.unreadCount,
          hostAvailable: !hostGone,
        });
        const trayAction: TodaySwipeTrayAction | null = act.removable
          ? { label: t.remove, tone: "destructive", onCommit: () => void removeFromToday(it.recipientId) }
          : act.blocker === "unread"
            ? {
                label: t.readReply,
                tone: "guidance",
                // GUIDANCE ONLY. Opening the conversation is what marks it read, exactly as a tap
                // on the card's own control would — nothing is marked read from the swipe itself.
                onCommit: () => {
                  setConvoOverride((m) => ({ ...m, [it.recipientId]: true }));
                  setSwipeOpenId(null);
                },
              }
            : {
                label: t.respondFirst,
                tone: "guidance",
                /*
                  The three first-response buttons are already on the card and already explain what
                  is required, so this closes the tray and puts them back in front of the person
                  rather than inventing a second way to answer. It submits nothing.
                */
                onCommit: () => {
                  setSwipeOpenId(null);
                  setAsking(null);
                },
              };
        return (
          <TodaySwipeAction
            key={it.announcementId}
            action={trayAction}
            open={swipeOpenId === it.recipientId}
            onOpenChange={(o: boolean) => setSwipeOpenId(o ? it.recipientId : null)}
            busy={removing === it.recipientId}
          >
          <article
            ref={node => { if (node) cards.current.set(it.announcementId, node); else cards.current.delete(it.announcementId); }}
            tabIndex={-1}
            data-focused={it.announcementId === targetId ? "1" : "0"}
            data-testid="announcement-item"
            data-answered={answered ? "1" : "0"}
            data-removable={act.removable ? "1" : "0"}
            data-blocker={act.blocker ?? ""}
            className="flex flex-col gap-3 rounded-2xl border border-white/[0.08] bg-white/[0.03] px-4 py-4"
          >
            {/*
              WHO IS ASKING, when the provider gave BTY a name. Never an email, and never invented:
              a Host whose name could not be read simply is not named here.
            */}
            {it.hostDisplay || it.unreadCount > 0 ? (
              <div className="flex items-center justify-between gap-2">
                <span className="text-[0.78rem] text-white/55" data-testid="announcement-host">
                  {it.hostDisplay ?? ""}
                </span>
                <NewMessageBadge n={it.unreadCount} locale={locale} />
              </div>
            ) : null}

            <p className="text-[0.95rem] leading-6 text-white/85">{it.hostFraming}</p>

            {it.sourceUrl ? (
              <a
                href={it.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="announcement-source-link"
                className="text-[0.8rem] font-medium text-[#C9A66B]"
              >
                {t.openInTeams}
              </a>
            ) : null}

            {/*
              ★ THE TRUTH, SAID PLAINLY AND ONCE. Not a modal, not an alert — a quiet line where the
              controls used to be, so the absence of the answer buttons is explained rather than
              merely noticed. The snapshot uuid is never shown: it identifies nobody to a reader and
              would be leaking an internal id to say nothing.
            */}
            {hostGone ? (
              <p className="text-[0.8rem] text-white/55" data-testid="announcement-host-gone">
                {t.hostGone}
              </p>
            ) : null}

            {hostGone && !answered ? null : answered ? (
              <p className="text-[0.8rem] text-white/55" data-testid="announcement-answered">
                {it.response === "ACKNOWLEDGED"
                  ? t.answeredGotIt
                  : it.response === "QUESTION"
                    ? t.answeredQuestion
                    : t.answeredHelp}
              </p>
            ) : asking === it.announcementId ? (
              <div className="flex flex-col gap-2" data-testid="announcement-question-form">
                <label className="text-[0.8rem] text-white/60" htmlFor={`q-${it.announcementId}`}>
                  {t.questionPrompt}
                </label>
                <textarea
                  id={`q-${it.announcementId}`}
                  value={questionText}
                  maxLength={1000}
                  onChange={(e) => setQuestionText(e.target.value)}
                  className="min-h-[4.5rem] rounded-lg border border-white/[0.12] bg-white/[0.04] px-3 py-2 text-sm text-white/90"
                />
                <button
                  type="button"
                  data-testid="announcement-question-send"
                  disabled={busy === it.announcementId || questionText.trim().length === 0}
                  onClick={() => void respond(it.announcementId, "QUESTION", questionText)}
                  className="self-start rounded-lg bg-white px-4 py-2 text-sm font-semibold text-[#0B1F3A] disabled:opacity-50"
                >
                  {t.questionSend}
                </button>
              </div>
            ) : (
              /*
                ★ ONE STACK, FULL-WIDTH, 44px TARGETS (production defect, 2026-09-02).

                MEASURED at 390px with real touch events: these three wrapped onto two lines, and
                "I have a question" ended up 8px above "I need help applying this". A tap SIX
                pixels below the intended button landed on the one under it and committed
                HELP_NEEDED instantly, with no question text — which is exactly what production
                shows for a person who reports choosing "I have a question": HELP_NEEDED stored,
                question_text NULL. Write-once then made that permanent.

                The mapping was never wrong. The geometry was: a 38px irreversible target sitting
                8px under a benign one, in a wrap order the label lengths decide. Stacking removes
                the wrap (so no label edit can rearrange them), full width removes the horizontal
                near-miss, and 2.75rem is the thumb target this app already uses on the Saved for
                later controls. gap-3 keeps a slip inside the button it started in.
              */
              <div className="flex flex-col gap-3">
                <button
                  type="button"
                  data-testid="announcement-got-it"
                  disabled={busy === it.announcementId}
                  onClick={() => void respond(it.announcementId, "ACKNOWLEDGED")}
                  className="min-h-[2.75rem] w-full rounded-lg bg-[#C9A66B] px-3.5 py-2 text-sm font-semibold text-[#0B1F3A] disabled:opacity-60"
                >
                  {t.gotIt}
                </button>
                <button
                  type="button"
                  data-testid="announcement-question"
                  disabled={busy === it.announcementId}
                  onClick={() => setAsking(it.announcementId)}
                  className="min-h-[2.75rem] w-full rounded-lg border border-white/15 px-3.5 py-2 text-sm font-medium text-white/80 disabled:opacity-60"
                >
                  {t.question}
                </button>
                <button
                  type="button"
                  data-testid="announcement-help"
                  disabled={busy === it.announcementId}
                  onClick={() => void respond(it.announcementId, "HELP_NEEDED")}
                  className="min-h-[2.75rem] w-full rounded-lg border border-white/15 px-3.5 py-2 text-sm font-medium text-white/80 disabled:opacity-60"
                >
                  {t.help}
                </button>
              </div>
            )}

            {/*
              ★ THE CONVERSATION CONTINUES WHERE THE ONE-SHOT ANSWER USED TO STOP.

              ★ MEASURED PRODUCTION FAILURE (2026-09-06). A real recipient with response=QUESTION, a
              Host reply waiting and unread=1 saw only "You asked a question" and had NO way to
              reach it. Two things were wrong, and both are repaired here.

              (1) ACKNOWLEDGED opened a composer it had no business opening. `answered` was the gate,
                  and "Got it" is an ENDING — offering a reply box under it invents a conversation
                  nobody started. It now needs a real message to exist first.

              (2) A conversation that exists was reachable only by scrolling to a component that
                  rendered NOTHING until its fetch resolved. Waiting is now visible, and anything
                  unread AUTO-EXPANDS so the person never has to find a control to be told
                  somebody answered them.

              ★ HANDLED DOES NOT APPEAR HERE, AND CANNOT. `handled_at` is the HOST's workflow state;
              it is not in `RecipientProjection` at all, so no branch on this surface can read it.
              A recipient can always reply, and that reply clears the flag in the same database
              transaction — the Host never has to press Reopen first.
            */}
            {canConverse ? (
              <div className="flex flex-col gap-2">
                <button
                  type="button"
                  data-testid="announcement-conversation-toggle"
                  data-open={convoOpen ? "1" : "0"}
                  aria-expanded={convoOpen}
                  onClick={() => setConvoOverride((m) => ({ ...m, [it.recipientId]: !convoOpen }))}
                  className={
                    "min-h-[2.75rem] self-start text-[0.82rem] font-medium " +
                    (it.unreadCount > 0 ? "text-[#E5B769]" : "text-white/60 hover:text-white/80")
                  }
                >
                  {convoOpen ? t.hideConversation : t.openConversation}
                  {it.unreadCount > 0 ? t.newCount(it.unreadCount) : ""}
                </button>

                {/*
                  MOUNTED ONLY WHEN OPEN, DELIBERATELY. Opening is what performs the read — the
                  component's own fetch is the mark-read call — so mounting it collapsed would mark
                  a Host reply read that the person never actually saw.
                */}
                {convoOpen ? (
                  <TrackConversation
                    recipientId={it.recipientId}
                    locale={locale}
                    counterpartName={it.hostDisplay}
                    onChanged={load}
                    // No Host, no composer. Reading what was already said stays untouched.
                    readOnly={hostGone}
                  />
                ) : null}
              </div>
            ) : null}

            {failed === it.announcementId ? (
              <p className="flex items-center gap-2 text-[0.78rem] text-white/60" data-testid="announcement-error">
                <span>{t.failed}</span>
                <button
                  type="button"
                  onClick={() => setFailed(null)}
                  className="rounded-md border border-white/15 px-2 py-0.5 text-[0.75rem] font-medium text-white/70"
                >
                  {t.retry}
                </button>
              </p>
            ) : null}
            {/*
              ★ THE GESTURE IS NEVER THE ONLY PATH. A hidden swipe as the sole way to do a thing is
              undiscoverable and unreachable without touch, so the same action is also a real,
              focusable button on the card. It is quiet — this is tidying, not a call to act.
            */}
            {trayAction ? (
              <button
                type="button"
                data-testid="announcement-remove"
                data-tone={trayAction.tone}
                disabled={removing === it.recipientId}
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
    </section>
  );
}
