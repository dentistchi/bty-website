/**
 * The one message BTY sends into Teams. PURE — no I/O, no DB, no side effects.
 *
 * WHY IT IS THIS SHORT. The person receiving it may never have opened BTY. They get one
 * interruption, and it has to answer three things before they decide whether to care:
 * who is asking, what they want, and where to go. Anything past that is noise arriving
 * from an app they do not use yet.
 *
 * ★ THE HOST'S FRAMING, NEVER THE SOURCE MESSAGE. The tracked Teams message is evidence the
 * Host saved; it lives in a channel or chat whose membership BTY has NOT verified this
 * recipient belongs to. Quoting it here would republish someone else's message to an
 * audience the original conversation never had. The Host wrote the framing FOR these people,
 * so the framing is the only body that is theirs to receive after account
 * linking. A recipient awaiting sign-in gets the generic instructions.
 *
 * This text is the accessible summary of an app-opening card. The card supplies the exact
 * personal-tab destination; the message names where the response is actually recorded. A chat
 * reply is not an acknowledgment, and must not look like one.
 */

/** Long enough for any framing a Host can type (the DB caps it at 1000) plus the wrapper. */
export const PROACTIVE_TEXT_MAX = 1400;

export type ProactiveMessageInput = {
  /** Provider-supplied Host name, or null when it could not be resolved. */
  hostName: string | null;
  /** The Host's own words from the Track dialog. */
  hostFraming: string;
  needsFirstSignIn?: boolean;
  trackingMode?: "acknowledgment" | "response" | null;
};

/**
 * Markdown for a Bot Framework `message` activity.
 *
 * A missing Host name degrades to "Someone on your team" rather than an empty lead-in or a
 * placeholder: the recipient still learns this came from a person, and no identifier is
 * invented to fill the gap. An email would fill it perfectly and is exactly what must not be
 * used -- a notification is not the place an employee address gets disclosed.
 */
export function buildProactiveMessage(input: ProactiveMessageInput): string {
  if (input.needsFirstSignIn) {
    return "You have a request in BTY. In Teams, open BTY and select **Continue with Microsoft** to see it.";
  }
  const who = input.hostName?.trim() || "Someone on your team";
  // Leave room for the action guidance even when the Host used the full framing allowance.
  const framing = input.hostFraming.trim().slice(0, 1000);
  const action = input.trackingMode === "acknowledgment"
    ? "Open the announcement in BTY and select I acknowledge."
    : input.trackingMode === "response"
      ? "Open the request in BTY and submit your response."
      : "Open the request in BTY to reply.";
  const text = [
    `**${who}** asked you to follow up in BTY.`,
    "",
    framing,
    "",
    `${action} Replies typed in this chat are not submitted.`,
  ].join("\n");
  return text.length > PROACTIVE_TEXT_MAX ? `${text.slice(0, PROACTIVE_TEXT_MAX - 1)}…` : text;
}
