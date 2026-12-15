import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { ensureActionCapture } from "@/lib/bty/action-capture/ensureActionCapture.server";
import { resolveBtyUserFromMicrosoftIdentity } from "@/lib/bty/identity-link/microsoftIdentityLink.server";
import { verifyBotFrameworkToken } from "@/lib/bty/teams/botTokenVerifier.server";
import {
  parseTeamsMessageAction,
  readActivityIdentity,
  parseTeamsTrackSubmission,
  readCommandId,
  resolveServiceUrl,
  TEAMS_COMMAND_TRACK,
  TEAMS_INVOKE_FETCH_TASK,
  type TeamsInvokeName,
} from "@/domain/teams/invokeActivity";
import { trackDialogCard, trackConfirmationCard, TRACK_SHARED_CONTENT_DISCLOSURE_VERSION } from "@/lib/bty/teams/trackDialogCard";
import { trackAnnouncement } from "@/lib/bty/announcement/trackAnnouncement.server";
import { scheduleTrackNotifications } from "@/lib/bty/announcement/trackNotifications.server";
import { isTrackingMode } from "@/domain/announcement/trackingEvidence";
import { isCollaborationParticipant } from "@/domain/authority/collaborationParticipant";
import { parseTrainingCardAction, adaptiveCardResponse, buildNoticeCard } from "@/domain/teams/trainingCard";
import { handleTrainingCardAction } from "@/lib/bty/foundry/teams/teamsTrainingBot.server";
import { rememberTenantRoute } from "@/lib/bty/teams/tenantRoute.server";
import { scheduleActionReceipt } from "@/lib/bty/teams/actionReceipt.server";
import { parsePickedRecipients } from "@/domain/announcement/trackedAnnouncement";
import { parseTrackChatGuidance } from "@/domain/teams/trackChatGuidance";
import { scheduleTrackChatGuidance } from "@/lib/bty/teams/trackChatGuidance.server";
import { readTrackAnnouncementContent } from "@/domain/teams/trackAnnouncementContent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/bty/teams/invoke — the Teams "Save to BTY" message action. Slice T1.
 *
 * Save adds a personal capture and confirms it to the caller. It creates no Action Contract,
 * deadline, verification obligation, XP, AIR, or Today commitment.
 *
 * THE ORDER OF OPERATIONS IS THE SECURITY MODEL:
 *
 *   1. verify the Bot Framework token          ← until this passes, the body is attacker input
 *   2. parse the activity                      ← pure, no I/O, returns a refusal not an exception
 *   3. resolve (tid, aadObjectId) -> BTY user  ← the ONLY identity authority
 *   4. create the capture for THAT user id
 *
 * Nothing is read from the body before step 1, and `user_id` is never read from the body at all —
 * it is derived in step 3 or the request does not write.
 *
 * WHY SERVICE-ROLE IS SAFE HERE. There is no browser session on a Teams invoke, and
 * `bty_action_captures` is RLS-on with zero policies, so the write must go through the admin
 * client. That client is a transport, NOT an authority: the only user id it may write is the one
 * the resolver returned for a Microsoft-signed caller. A service-role client that wrote a
 * body-supplied id would be an authority, which is exactly the mistake this shape prevents.
 *
 * NO GRAPH. Teams delivers the selected message in the invoke itself, so this integration holds
 * zero delegated and zero application Microsoft Graph permissions and reads no other message.
 */

/**
 * Successful Save and Track use a `task.continue` Adaptive Card for both invoke names.
 * A plain `message` response rendered nothing on the Founder's iPhone after a successful Save.
 */
const ADAPTIVE_CARD = "application/vnd.microsoft.card.adaptive";

/**
 * ★ `height` IS A PARAMETER SO THE EXPERIMENT CANNOT REACH A FAILURE MESSAGE.
 *
 * Successes and refusals share this card builder, and the refusals are longer sentences
 * ("Sign in to BTY with Microsoft first.", "Add a line about what they should know or do."). Pinning
 * a numeric pixel height globally would risk clipping the one message a person actually needs to
 * read. Only the terminal SUCCESS passes a number; everything else keeps `"small"`, exactly as it
 * shipped.
 */
function confirmationCard(text: string, height: number | "small" = "small") {
  return {
    /*
      ★ NO `title`, DELIBERATELY (2026-09-07, Founder device observation).

      It was "BTY", which Teams painted as the dialog's header — above a command Teams had ALREADY
      attributed to BTY, inside a sheet the person opened from BTY. The brand appeared three times
      to say one thing, and the header is what made a one-line acknowledgement read as the top of an
      unfinished form.

      `height`/`width: "small"` are kept because they are the only size request the platform takes;
      Teams mobile still presents a task module as a sheet, so this asks for the smallest one rather
      than pretending we control it.
    */
    height,
    width: "small",
    card: {
      contentType: ADAPTIVE_CARD,
      content: {
        $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
        type: "AdaptiveCard",
        version: "1.4",
        // Default size, not "Medium": a receipt, not a headline.
        body: [{ type: "TextBlock", text, wrap: true }],
      },
    },
  };
}

function say(text: string, invokeName?: TeamsInvokeName) {
  return invokeName
    ? dialog(confirmationCard(text))
    : NextResponse.json({ composeExtension: { type: "message", text } });
}

/*
  ★ DEVICE-GATED EXPERIMENT (2026-09-07). Teams iOS renders this confirmation inside a nearly
  full-height sheet even at `height: "small"`, and the empty space is the DIALOG CONTAINER, not card
  padding — so no amount of trimming the Adaptive Card can reach it. Teams documents numeric pixel
  heights for message-extension dialogs; whether the mobile client honours them is unknown and
  cannot be feature-detected, so these two numbers exist to be measured on a phone.

  If the sheet is still nearly full height afterwards, that is the answer: the remaining whitespace
  is platform chrome, and the next attempt must not be another Adaptive Card layout change.
*/
/**
 * Asked for, and measured NOT to matter: 130 and "small" produce the same nearly full-height sheet
 * on Teams iOS. Kept rather than reverted because it is the honest request — this is the size the
 * confirmation wants — and because reverting it would erase the record of what was tried.
 */
const SAVE_CONFIRM_HEIGHT = 130;

/**
 * ★ TEAMS iOS CONFIRMATION TRANSPORT — SETTLED BY DEVICE MEASUREMENT. DO NOT RE-LITIGATE.
 *
 * Four things were tried on the Founder's iPhone. Only one of them is visible to a human being:
 *
 *   task.type = "message"               INVISIBLE. Tried twice. Both invokes fully successful —
 *                                       JWT valid, identity RESOLVED, capture written, HTTP 200.
 *                                       The save worked and the person could not tell.
 *   composeExtension.type = "message"   INVISIBLE. Tried once, 2026-09-07, on a successful Save.
 *                                       Different response FAMILY from the above, same outcome.
 *   task.type = "continue" + card       VISIBLE. The only shape that reaches the user.
 *   height: "small" vs height: 130      NO APPARENT DIFFERENCE. The sheet stays nearly full
 *                                       height, so the whitespace is Teams iOS dialog chrome and
 *                                       is not reachable from here.
 *
 * ★ WHAT THAT MEANS FOR ANYONE EDITING THIS FILE. Both "message" response families are documented
 * for exactly this case and both render nothing on this platform. Documentation describes the
 * platform's intent; the client decides what it paints. Neither may be reintroduced on the strength
 * of a citation — only on a NEW device experiment that someone actually ran.
 *
 * A confirmation nobody sees is worse than a heavy one. The card stays.
 *
 * The sheet is still bigger than the sentence deserves, and that is now a known platform limit
 * rather than an open problem: it cannot be fixed with layout, padding, width, content or height.
 */

/** A dialog (or a confirmation) rather than a bare message — see the card note above. */
function dialog(value: unknown) {
  return NextResponse.json({ task: { type: "continue", value } });
}

/*
  ★ SUCCESS IS AN ACKNOWLEDGEMENT, NOT A SENTENCE ABOUT THE BRAND.

  "Saved to BTY." said BTY a third time — after Teams' own command attribution and after the
  dialog header. The person invoked this FROM BTY; they know where it went. A check mark and one
  word is the whole message.

  Failures keep their words, because a failure has to say what did not happen, but they stop
  leading with the brand too: "Couldn't save." is the same fact in fewer words, and none of them
  exposes an internal code.
*/
const MSG = {
  saved: "\u2713 Saved",
  trackNoFraming: "Add a line about what they should know or do.",
  trackNoPeople: "Choose at least one person.",
  trackNoSource: "BTY couldn't read the original message.",
  trackFailed: "Couldn't start tracking.",
  notInOrg: "BTY isn't available for this account.",
  signIn: "Sign in to BTY with Microsoft first.",
  cannotSave: "Couldn't save this message.",
  serverBusy: "Couldn't save. Please go again in a moment.",
} as const;

export async function POST(req: NextRequest) {
  // 1. AUTHENTICATE FIRST. The body is not read until this passes.
  const verified = await verifyBotFrameworkToken(
    req.headers.get("authorization"),
    process.env.TEAMS_BOT_APP_ID,
  );
  if (!verified.ok) {
    // 401 with no detail. The sanitized reason is already logged by the verifier.
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let activity: unknown;
  try {
    activity = await req.json();
  } catch {
    return say(MSG.cannotSave);
  }

  /*
    1a. ROUTING, LEARNED FROM VERIFIED TRAFFIC ONLY (Teams Chat-Native Training V1).

    A Bot Framework `serviceUrl` is per-tenant and regional, and Microsoft's guidance is that a bot
    OBSERVES it rather than knows it. This is the one place that holds BOTH a verified token and
    the body it authenticated, so it is the only place the value may be believed.

    `resolveServiceUrl` is the EXISTING strict rule — it checks the activity's value against the
    token's own claim and refuses a mismatch — and this records the result against the tenant the
    same verified activity names. Deliberately BEFORE the parse: installation and conversation
    updates carry routing too, and they are exactly the first traffic BTY sees from a new person.

    Fail-soft and fire-and-forget: bookkeeping must never turn a working command into an error.
  */
  const locale = typeof (activity as { locale?: unknown })?.locale === "string" &&
    ((activity as { locale: string }).locale.toLowerCase().startsWith("ko")) ? "ko" : "en";
  const trackSay = (ko: string, en: string) => dialog(confirmationCard(locale === "ko" ? ko : en));
  const identity = readActivityIdentity(activity);
  const routing = resolveServiceUrl(activity, verified.payload.serviceurl);
  const isChatMessage = (activity as { type?: unknown } | null)?.type === "message";
  const cardAction = parseTrainingCardAction(activity);
  if ((!isChatMessage || cardAction.ok) && readCommandId(activity) !== TEAMS_COMMAND_TRACK && identity && routing.url) {
    const adminForRoute = getSupabaseAdmin();
    if (adminForRoute) {
      await rememberTenantRoute(adminForRoute, { tenantId: identity.tenantId, serviceUrl: routing.url });
    }
  }

  /*
    1b. A TRAINING CARD ACTION (Teams Chat-Native Training V1).

    Handled HERE — after verification, after identity — and never on a second endpoint: adding an
    unauthenticated callback would be a way around the order this file exists to enforce. The verb
    allow-list lives in the pure parser; anything outside it falls through to the ordinary refusal
    below rather than being answered.
  */
  if (cardAction.ok) {
    if (!identity) {
      return NextResponse.json(adaptiveCardResponse(buildNoticeCard(MSG.notInOrg)));
    }
    const adminForCard = getSupabaseAdmin();
    if (!adminForCard) {
      return NextResponse.json(adaptiveCardResponse(buildNoticeCard(MSG.serverBusy)));
    }
    const result = await handleTrainingCardAction(adminForCard, cardAction, identity);
    return NextResponse.json(adaptiveCardResponse(result.card));
  }

  // A chat reply is not evidence for any particular Track. Explain the next step in the
  // authenticated personal conversation instead of silently accepting a guessed "yes".
  if (isChatMessage) {
    const guidance = parseTrackChatGuidance(activity, process.env.TEAMS_BOT_TENANT_ID);
    if (guidance && routing.reason === "ok" && routing.url) {
      scheduleTrackChatGuidance({ ...guidance, serviceUrl: routing.url });
    }
    return new NextResponse(null, { status: 200 });
  }

  // 2. PARSE (pure). An invoke this slice does not implement gets a safe refusal — this is a
  //    single-purpose message action, deliberately not a general bot.
  const parsed = parseTeamsMessageAction(activity);
  if (!parsed.ok) {
    // A refusal logs its reason code and nothing else. App-lifecycle activities land here too --
    // Teams sends `installationUpdate` and `conversationUpdate` to the same endpoint when the app
    // is installed -- so this path is ordinary traffic, not an incident.
    /*
      Slice A1 — name the command even when the parse failed, because the two failures need
      different words and, more importantly, different diagnosis. A Track submit that arrives
      WITHOUT `messagePayload` is the one platform behaviour this slice could not measure in
      advance (Microsoft's documented submitAction sample is compose-context and does not show
      it). If that is what is happening, it must be loud in the log rather than look like an
      unreadable message.
    */
    const cmd = readCommandId(activity);
    console.error("[teams-invoke] activity refused", { code: parsed.code, command: cmd ?? "unknown" });
    return cmd === TEAMS_COMMAND_TRACK
      ? trackSay("원본 메시지를 확인할 수 없습니다. Teams 메시지에서 공지 추적을 다시 열어 주세요.", MSG.trackNoSource)
      : say(MSG.cannotSave);
  }

  const admin = getSupabaseAdmin();
  if (!admin) {
    console.error("[teams-invoke] admin client unavailable");
    return say(MSG.serverBusy, parsed.invokeName);
  }

  // 3. IDENTITY. `aadObjectId` is the Entra `oid`; `from.id` and email are never consulted.
  const resolution = await resolveBtyUserFromMicrosoftIdentity(admin, parsed.tenantId, parsed.aadObjectId);

  if (resolution.status !== "RESOLVED") {
    // NOT_LINKED must never create a user, and an ambiguous or failed lookup must never guess one.
    // The status is a fixed enum, never an identifier, so it is safe to record and worth having:
    // it is the difference between "this person has no BTY account" and "the lookup broke".
    console.error("[teams-invoke] identity not resolved", { status: resolution.status });
    return say(resolution.status === "NOT_LINKED" ? MSG.signIn : MSG.serverBusy, parsed.invokeName);
  }

  /*
    3a. COLLABORATION PARTICIPANT — ONE RULE, BOTH COMMANDS (2026-09-04).

    Save and Track are collaboration, not organizational authoring, so they share one floor and it
    is applied HERE — once, above the command branch — rather than as a per-command gate that can
    drift. `isCollaborationParticipant` is pure and takes only what has already been verified: the
    resolver's status, and the tenant from the activity the Bot Framework token authenticated.

    ★ WHAT THIS TIGHTENED. The Entra app is multi-tenant, so a person in a FOREIGN tenant could
    resolve to a canonical BTY user. Save had no tenant check at all; Track was incidentally
    shielded by `hasHostCapability` — an accident of grants, not a decided boundary. Both now state
    the boundary explicitly, and measured against production it refuses nobody: all 15
    Microsoft-linked users are in BTY's tenant.

    ★ WHAT THIS OPENED, DELIBERATELY. Track no longer asks for `canTrackWithBty` (active Platform
    Admin OR active Foundry Host). Measured before changing it: exactly 3 of 15 Microsoft-linked
    people qualified, and every announcement ever created belongs to 2 of them. Asking a colleague
    to acknowledge a message is not an act of organizational authority, and requiring a Host grant
    for it was the reason a real DSO user could not use the product they were being shown.

    ★ WHAT THIS DID NOT TOUCH. Event creation, Training authoring, publishing, assignment and every
    XP-affecting route keep their Manager+ authority; none of them can reach this function.
  */
  const participant = isCollaborationParticipant({
    resolutionStatus: resolution.status,
    tenantId: parsed.tenantId,
    btyTenantId: process.env.TEAMS_BOT_TENANT_ID,
  });
  if (!participant.participant) {
    console.error("[teams-invoke] not a collaboration participant", { reason: participant.reason });
    return say(participant.reason === "tenant_not_configured" ? MSG.serverBusy : MSG.notInOrg, parsed.invokeName);
  }

  /*
    3b. WHICH COMMAND (Slice A1). `value.commandId` was already on the real wire before A1 —
    measured on the Founder's iPhone, 2026-08-31 — so telling the two message actions apart needs
    no new platform dependency. An unknown id is refused rather than defaulted to Save: a silent
    default is how a future command quietly writes the wrong object.
  */
  if (readCommandId(activity) === TEAMS_COMMAND_TRACK) {
    /*
      3c. TRACK IS A COLLABORATION ACTION (2026-09-04 — supersedes "Track is a Host action").

      It used to require `canTrackWithBty` (active Platform Admin OR active Foundry Host), on the
      reasoning that Track is an act of authority. Measured, that reasoning cost the product a real
      demonstration: 3 of 15 Microsoft-linked people qualified, and a DSO employee shown BTY found
      the action in the menu and was told it was not available on their account.

      Asking a colleague to acknowledge a message is not organizational authority. The floor is now
      the participant rule in step 3a — the SAME floor Save passes — and it sits above this branch
      so there is no per-command authorization left in this file to drift.

      Teams still decides who SEES a message action and gives an app no way to hide one per-user,
      so the server remains the only place any boundary can live. That boundary is 3a, and it is
      ahead of the dialog and ahead of every write: a submit forged past the People Picker meets
      exactly the same check.
    */
    // The dialog itself. Nothing is written for merely opening it.
    if (parsed.invokeName === TEAMS_INVOKE_FETCH_TASK) {
      return dialog(trackDialogCard(locale));
    }

    const submission = parseTeamsTrackSubmission(activity);
    if (!submission.ok) {
      const message = submission.code === "missing_mode"
        ? (locale === "ko" ? "확인 필요 또는 응답 필요를 선택하세요." : "Choose acknowledgment required or response required.")
        : submission.code === "missing_framing"
          ? (locale === "ko" ? "공지에 대한 안내를 작성하세요." : MSG.trackNoFraming)
          : (locale === "ko" ? "추적할 다른 사람을 한 명 이상 선택하세요." : "Select at least one other person to track.");
      // Display-only recovery of the setup form. No submitted identity or audience is
      // reused, and every eventual retry goes through the canonical parser again.
      const display = (activity as { value?: { data?: { hostFraming?: unknown; trackingMode?: unknown } } })?.value?.data;
      return dialog(trackDialogCard(locale, {
        hostFraming: typeof display?.hostFraming === "string" ? display.hostFraming.slice(0, 1000) : "",
        ...(isTrackingMode(display?.trackingMode) ? { trackingMode: display.trackingMode } : {}),
      }, message));
    }

    // All non-ok routing results (absent, invalid, mismatch) fail closed before creation.
    // Track never pre-saves a tenant route. Log only the fixed reason enum, never coordinates.
    if (routing.reason !== "ok" || !routing.url) {
      console.error("[teams-invoke] track routing refused", { reason: routing.reason });
      return trackSay(
        "이 메시지의 출처를 확인할 수 없어 추적하지 않았습니다.",
        "BTY couldn’t verify where this message came from. Nothing was tracked.",
      );
    }

    // Already-open older forms did not disclose source sharing. Preserve their original
    // semantics instead of publishing a private capture as an upgrade side effect.
    const sharingDisclosed = (activity as { value?: { data?: { sharedContentDisclosureVersion?: unknown } } })
      ?.value?.data?.sharedContentDisclosureVersion === TRACK_SHARED_CONTENT_DISCLOSURE_VERSION;
    const content = sharingDisclosed ? readTrackAnnouncementContent(activity) : { ok: true as const, text: null };
    if (!content.ok) return trackSay(
      "선택한 메시지가 너무 깁니다. 16,000자 이내의 메시지를 선택해 주세요. 추적하지 않았습니다.",
      "This message exceeds 16,000 characters. Choose a shorter message. Nothing was tracked.",
    );
    const tracked = await trackAnnouncement(admin, {
      ownerUserId: resolution.userId,
      actorAadObjectId: parsed.aadObjectId,
      capture: parsed.capture,
      hostFramingRaw: submission.hostFraming,
      pickedRaw: submission.pickedRaw,
      trackingMode: submission.trackingMode,
      serviceUrl: routing.url,
      ...(sharingDisclosed ? { sharedSourceText: content.text } : {}),
    });

    if (!tracked.ok) {
      if (tracked.reason === "zero_recipients") {
        return dialog(trackDialogCard(locale, {
          trackingMode: submission.trackingMode,
          hostFraming: submission.hostFraming,
        }));
      }
      if (tracked.reason === "invalid_actor") return trackSay(
        "BTY 계정을 확인할 수 없습니다.",
        "Your BTY account could not be verified.",
      );
      if (tracked.reason === "invalid_recipients" || tracked.reason === "recipient_check_unavailable") {
        const microsoftConnectionFailed = tracked.checkFailure === "config" || tracked.checkFailure === "tenant_mismatch"
          || tracked.checkFailure === "token" || tracked.checkFailure === "permission";
        const unavailableMessage = microsoftConnectionFailed
          ? (locale === "ko" ? "Microsoft에 연결해 계정을 확인하지 못했습니다. BTY 관리자에게 Microsoft 연결 상태를 확인해 달라고 요청하세요. 선택한 사람과 입력한 내용은 유지했습니다."
            : "BTY couldn’t connect to Microsoft to check these accounts. Ask your BTY administrator to check the Microsoft connection. Your selections have been kept.")
          : (locale === "ko" ? "지금은 받는 사람의 Teams 계정을 확인할 수 없습니다. 선택한 사람과 입력한 내용은 유지했습니다. 잠시 후 다시 시도하세요."
            : "We couldn’t check the recipients’ Teams accounts right now. Please try again shortly. Your selections have been kept.");
        const message = tracked.reason === "invalid_recipients"
          ? (locale === "ko" ? "선택한 사람을 확인할 수 없습니다. 회사 Teams 계정으로 다시 선택하세요."
            : "We couldn’t verify everyone selected. Choose their work Teams accounts and try again.")
          : unavailableMessage;
        return dialog(trackDialogCard(locale, {
          hostFraming: submission.hostFraming,
          trackingMode: submission.trackingMode,
          ...(tracked.reason === "recipient_check_unavailable"
            ? { recipientOids: parsePickedRecipients(submission.pickedRaw) }
            : {}),
        }, message));
      }
      console.error("[teams-invoke] track refused", { reason: tracked.reason });
      const copy =
        tracked.reason === "invalid_framing"
          ? MSG.trackNoFraming
          : MSG.trackFailed;
      return trackSay("공지 추적을 시작하지 못했습니다. 다시 시도하세요.", copy);
    }

    // Track is already committed. Keep the invoke fast and let the existing delivery
    // claims decide whether each frozen recipient can be told after the response.
    // An idempotent Track retry can recover a definite delivery failure, but never
    // resets a notified_at or an ambiguous send marker.
    const notificationStatus = scheduleTrackNotifications(admin, {
      announcementId: tracked.announcementId,
      ownerUserId: resolution.userId,
    });
    if (!tracked.alreadyExisted) {
      scheduleActionReceipt(admin, {
        tenantId: parsed.tenantId, aadObjectId: parsed.aadObjectId, serviceUrl: routing.url, action: "track", locale,
        announcementId: tracked.announcementId,
        hostFraming: submission.hostFraming,
        sourceUrl: parsed.capture.source_url ?? null,
        trackingMode: submission.trackingMode,
      });
    }
    return dialog(trackConfirmationCard(tracked.count, locale, tracked.alreadyExisted, notificationStatus));
  }

  // 4. CAPTURE. A repeat Save on an active item returns the same confirmation. Only the write
  //    that adds the item to the Saved lane can schedule a new private message.
  const result = await ensureActionCapture(admin, {
    userId: resolution.userId,
    input: parsed.capture,
    // Explicit: this row exists because the person asked for it to be on their list.
    intent: "save",
  });
  if (!result.ok) {
    console.error("[teams-invoke] capture failed", { code: result.code });
    // A source we cannot read is the user's message being unusable; everything else is ours.
    const sourceProblem = result.code === "unsupported_provider" || result.code === "missing_identifier";
    return say(sourceProblem ? MSG.cannotSave : MSG.serverBusy, parsed.invokeName);
  }

  if (result.newlySaved && routing.url) {
    scheduleActionReceipt(admin, {
      tenantId: parsed.tenantId, aadObjectId: parsed.aadObjectId, serviceUrl: routing.url, action: "save", locale,
    });
  }
  return dialog(confirmationCard(locale === "ko" ? "✓ 저장했습니다" : MSG.saved, SAVE_CONFIRM_HEIGHT));
}
