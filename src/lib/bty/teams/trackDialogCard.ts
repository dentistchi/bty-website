import { TRACKING_COPY, type TrackingMode } from "@/domain/announcement/trackingEvidence";
/**
 * The "Track with BTY" dialog — a pure card builder. Slice A1.
 *
 * ONE dialog, two questions, one button. No follow-up timing, no AI rewrite, no Practice
 * selection, no deadline, no scoring, no advanced audience rules — every one of those is a later
 * decision that would make this one harder to answer.
 *
 * ★ THE AUDIENCE CONTROL IS THE WHOLE DESIGN.
 *
 * `graph.microsoft.com/users?scope=currentContext` searches "within the members of the current
 * conversation, such as chat or channel in which the particular card is sent". That matters for
 * three reasons, and the third is the one that made it the choice:
 *
 *   1. It needs NO Graph permission of BTY's own — the Teams client resolves the dataset.
 *   2. On submit it returns Microsoft Entra IDs, which is exactly the identity BTY already
 *      resolves on. No email, no UPN, no Bot Framework address.
 *   3. It makes selecting someone OUTSIDE the conversation structurally impossible, rather than
 *      something BTY has to filter for afterwards.
 *
 * WHAT IT CANNOT DO, AND WHY THERE IS NO "EVERYONE HERE". A picker searches; it does not
 * enumerate. There is no roster call behind it and no count. So V1 offers only "choose people" —
 * an "Everyone here — 12" that BTY could not verify would be a denominator it invented.
 */

const ADAPTIVE_CARD = "application/vnd.microsoft.card.adaptive";

/** The dataset that scopes the picker to this conversation. Exact string; a typo silently widens it. */
export const PEOPLE_PICKER_CURRENT_CONTEXT = "graph.microsoft.com/users?scope=currentContext";

export const TRACK_FIELD_FRAMING = "hostFraming" as const;
export const TRACK_FIELD_RECIPIENTS = "recipients" as const;
/** Distinguishes a form that showed the source-sharing disclosure from an already-open old form. */
export const TRACK_SHARED_CONTENT_DISCLOSURE_VERSION = 1;

/**
 * The dialog Teams renders for `composeExtension/fetchTask` on the Track command.
 *
 * `continue` with an Adaptive Card, matching the shape T1 already proved on device: a `message`
 * response rendered NOTHING on the Founder's iPhone on invokes that were otherwise completely
 * successful, so this integration returns cards.
 */
export function trackDialogCard(locale: "en" | "ko" = "en", retry?: {
  trackingMode?: TrackingMode;
  hostFraming: string;
  /** Display preselection only. A new submit must revalidate every selected identity. */
  recipientOids?: readonly string[];
}, validationMessage?: string) {
  const t = TRACKING_COPY[locale];
  return {
    title: t.title,
    height: "medium",
    width: "medium",
    card: {
      contentType: ADAPTIVE_CARD,
      content: {
        $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
        type: "AdaptiveCard",
        // 1.4 supports required inputs; the server validates independently.
        version: "1.4",
        body: [
          ...(validationMessage ? [{ type: "TextBlock", text: validationMessage, color: "Attention", wrap: true }] : []),
          { type: "TextBlock", wrap: true,
            text: locale === "ko" ? "선택한 메시지와 추가 안내가 BTY에서 선택한 사람들에게 공유됩니다."
              : "The selected message and your note will be shared with the people you choose in BTY." },
          { type: "Input.ChoiceSet", id: "trackingMode", style: "expanded", isMultiSelect: false, isRequired: true,
            label: locale === "ko" ? "어떤 확인이 필요한가요? (필수)" : "What do you need? (required)",
            ...(retry?.trackingMode ? { value: retry.trackingMode } : {}),
            errorMessage: locale === "ko" ? "추적 방식을 선택하세요." : "Choose a tracking mode.",
            choices: [
              { title: locale === "ko" ? "이 내용을 읽었는지 확인받기" : "Confirm they have read this", value: "acknowledgment" },
              { title: locale === "ko" ? "글로 답변받기" : "Ask for a written reply", value: "response" },
            ] },
          { type: "TextBlock", wrap: true, isSubtle: true,
            text: locale === "ko"
              ? "읽음 확인은 수신자가 BTY에서 ‘확인했습니다’를 눌러 완료합니다. 답변 요청은 BTY에서 보낸 사람과의 비공개 대화를 열어 글로 답합니다."
              : "To confirm reading, recipients press ‘I acknowledge’ in BTY. To reply, they open a private conversation with you in BTY and submit a written response." },
          {
            type: "Input.Text",
            id: TRACK_FIELD_FRAMING,
            ...(retry ? { value: retry.hostFraming } : {}),
            label: locale === "ko" ? "추가 안내 또는 질문 (필수)" : "Your note or question (required)",
            isRequired: true,
            errorMessage: locale === "ko" ? "무엇을 확인하거나 답변하면 되는지 짧게 적어 주세요." : "Write a short message explaining what they should confirm or reply to.",
            isMultiline: true,
            maxLength: 1000,
            placeholder: locale === "ko" ? "무엇을 확인하거나 어떤 질문에 답하면 되는지 적어 주세요." : "Tell them what to confirm or what question to answer.",
          },
          // Keep validation in the editable setup card, not a terminal receipt.
          // A rejected audience is cleared. Temporary lookup failures can keep its preselection.
          ...(retry && !validationMessage ? [{ type: "TextBlock", color: "Attention", wrap: true,
            text: locale === "ko" ? "Track할 다른 사람을 선택하세요." : "Choose someone else to track.",
          }] : []),
          {
            type: "Input.ChoiceSet",
            id: TRACK_FIELD_RECIPIENTS,
            label: locale === "ko" ? "알림을 받을 사람 (필수)" : "People to notify (required)",
            isRequired: true,
            errorMessage: locale === "ko" ? "본인 이외의 사람을 한 명 이상 선택하세요." : "Choose at least one other person.",
            // Teams resolves preselected Entra IDs through its dataset, including on mobile.
            ...(retry?.recipientOids?.length ? { value: retry.recipientOids.join(",") } : {}),
            choices: [],
            "choices.data": { type: "Data.Query", dataset: PEOPLE_PICKER_CURRENT_CONTEXT },
            isMultiSelect: true,
          },
        ],
        actions: [{ type: "Action.Submit", title: t.title,
          data: { sharedContentDisclosureVersion: TRACK_SHARED_CONTENT_DISCLOSURE_VERSION } }],
      },
    },
  };
}

/** Measured on a phone, not chosen for looks — see the note inside. */
export const TRACK_CONFIRM_HEIGHT = 170;

/** The one-line confirmation after a successful Track. Calm, and it states the denominator. */
export function trackConfirmationCard(count: number, locale: "en" | "ko" = "en", alreadyExisted = false,
  notificationStatus?: "scheduled" | "unavailable") {
  const people = count === 1 ? "1 person" : `${count} people`;
  return {
    // No `title` — see the note on the Save confirmation. Teams already attributes this to BTY.
    /*
      ★ DEVICE-GATED EXPERIMENT (2026-09-07): an explicit pixel height, because Teams iOS renders
      this inside a nearly full-height sheet even at "small" and the empty space is the DIALOG
      CONTAINER rather than card padding. 170 rather than Save's 130 because this receipt carries a
      second line — the destination guidance, which is navigation and stays.

      The SETUP dialog above is untouched at medium/medium: it holds a people picker and a text
      input, and shrinking it would be a different change with a different risk.
    */
    height: notificationStatus ? 230 : TRACK_CONFIRM_HEIGHT,
    width: "small",
    card: {
      contentType: ADAPTIVE_CARD,
      content: {
        $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
        type: "AdaptiveCard",
        version: "1.4",
        body: [
          { type: "TextBlock", text: locale === "ko" ? (alreadyExisted ? "✓ 기존 공지 추적을 유지했습니다" : "✓ 공지 추적을 시작했습니다") : (alreadyExisted ? "✓ Already tracking this announcement" : "\u2713 Tracking started"), wrap: true },
          /*
            ★ SAY WHERE IT WENT, STILL. A confirmation that only says "done" leaves the person to
            guess whether BTY kept anything and where to look -- measured: a real Track succeeded
            and the Host went looking for it and found nothing. The destination is part of the
            receipt, so it survives the 2026-09-07 lightening; only the HEADLINE became a check
            mark, and the denominator moved down beside the destination instead of competing with it.
          */
          {
            type: "TextBlock",
            text: locale === "ko" ? `${count}명 · Today → 공지 추적에서 확인하세요.` : `${people} · See it in Today → Track announcement.`,
            wrap: true,
            isSubtle: true,
            spacing: "Small",
          },
          ...(notificationStatus ? [{ type: "TextBlock", wrap: true, isSubtle: true, spacing: "Small",
            text: notificationStatus === "scheduled"
              ? (locale === "ko" ? "Teams 알림 전송을 준비하고 있습니다." : "Teams notifications are being prepared.")
              : (locale === "ko" ? "추적은 저장됐지만 Teams 알림 전송을 시작하지 못했습니다. 다시 Track하면 재시도합니다."
                : "Tracking saved. Teams notifications have not started. Try tracking again to retry."),
          }] : []),
        ],
      },
    },
  };
}
