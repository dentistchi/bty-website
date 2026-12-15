import { describe, expect, it } from "vitest";
import { buildTrackNotificationCard, buildTrackReceiptCard, trackSourceLink } from "./trackNotificationCard";

const ANNOUNCEMENT = "aaaaaaaa-0000-4000-8000-000000000001";
const SOURCE = "https://teams.microsoft.com/l/message/19%3Achat/123?context=chat";
const input = { announcementId: ANNOUNCEMENT, hostName: "Dr. Chi", hostFraming: "Please confirm the equipment is ready.", sourceUrl: SOURCE };

type OpenAction = { type: string; title: string; url: string };
const actions = (card: Record<string, unknown>) => card.actions as OpenAction[];
const text = (card: Record<string, unknown>) => JSON.stringify(card.body);

describe("Track notification handoff to the canonical BTY request", () => {
  it("shows the host's ask, separates the original conversation and opens this exact recipient request", () => {
    const card = buildTrackNotificationCard({ ...input, trackingMode: "response" });
    expect(text(card)).toContain("Dr. Chi");
    expect(text(card)).toContain(input.hostFraming);
    expect(text(card)).toContain("Replies typed in this chat are not submitted");
    expect(actions(card).map((a) => a.title)).toEqual(["Respond in BTY", "Open original Teams message"]);
    const deep = new URL(actions(card)[0]!.url);
    expect(deep.origin).toBe("https://teams.microsoft.com");
    expect(deep.pathname).toContain("/btyHome");
    const context = JSON.parse(deep.searchParams.get("context")!);
    expect(context.subEntityId).toContain(`announcement=${ANNOUNCEMENT}`);
    expect(context.subEntityId).toContain("announcementRole=recipient");
    expect(new URL(deep.searchParams.get("webUrl")!).searchParams.get("announcement")).toBe(ANNOUNCEMENT);
    expect(actions(card)[1]!.url).toBe(SOURCE);
    expect(actions(card).every((a) => a.type === "Action.OpenUrl")).toBe(true);
    expect(JSON.stringify(card)).not.toMatch(/Action.Submit|Action.Execute|Input.Text|source_preview|response_text/);
  });

  it("keeps request details private until the first Microsoft sign-in, while retaining the exact destination", () => {
    const card = buildTrackNotificationCard({ ...input, needsFirstSignIn: true });
    expect(text(card)).toContain("Continue with Microsoft");
    expect(text(card)).not.toContain(input.hostFraming);
    expect(text(card)).not.toContain("Dr. Chi");
    expect(JSON.stringify(card)).not.toContain(SOURCE);
    expect(actions(card)).toHaveLength(1);
    expect(actions(card)[0]!.title).toBe("Open BTY and sign in");
    expect(actions(card)[0]!.url).toContain(ANNOUNCEMENT);
  });

  it("acknowledgment mode names the app action rather than asking for a chat yes", () => {
    const ack = buildTrackNotificationCard({ ...input, trackingMode: "acknowledgment" });
    expect(actions(ack)[0]!.title).toBe("Acknowledge in BTY");
    expect(text(ack)).toContain("select I acknowledge");
    expect(text(ack)).not.toContain("submit your response");
    expect(text(buildTrackNotificationCard({ ...input, trackingMode: "response" }))).toContain("submit your response");
    const ko = buildTrackNotificationCard({ ...input, trackingMode: "response", locale: "ko" });
    expect(actions(ko)[0]!.title).toBe("BTY에서 답변하기");
    expect(text(ko)).toContain("이 채팅에 쓴 답변은 제출되지 않습니다");
  });

  it("gives useful app instructions when the target is invalid instead of emitting a broken deep link", () => {
    const card = buildTrackNotificationCard({ ...input, announcementId: "untrusted/path" });
    expect(text(card)).toContain("BTY → Today");
    expect(actions(card).map((a) => a.url)).toEqual([SOURCE]);
  });

  it("sender receipt identifies the request and opens its response summary", () => {
    const card = buildTrackReceiptCard({ ...input, locale: "en" });
    expect(text(card)).toContain(input.hostFraming);
    expect(actions(card)[0]!.title).toBe("View responses in BTY");
    const deep = new URL(actions(card)[0]!.url);
    expect(JSON.parse(deep.searchParams.get("context")!).subEntityId).toContain("announcementRole=host");
    expect(JSON.parse(deep.searchParams.get("context")!).subEntityId).toContain(ANNOUNCEMENT);
  });
});

describe("original Teams source URL", () => {
  it.each([
    SOURCE,
    "https://teams.cloud.microsoft/l/message/19%3Achat/123",
    "msteams://teams.microsoft.com/l/message/19%3Achat/123",
  ])("retains a real Teams message link: %s", (url) => expect(trackSourceLink(url)).toBe(url));

  it.each([
    null, "", "javascript:alert(1)", "data:text/html,x", "http://teams.microsoft.com/l/message/1/2",
    "https://teams.microsoft.com.evil.test/l/message/1/2", "https://evil.test/l/message/1/2",
    "https://teams.microsoft.com:bad/l/message/1/2", "https://fake:secret@teams.microsoft.com/l/message/1/2",
    "https://teams.microsoft.com:444/l/message/1/2",
    "https://teams.microsoft.com/l/entity/app/tab", "https://teams.microsoft.com/other",
  ])("drops a non-message, unsafe or foreign link: %s", (url) => expect(trackSourceLink(url)).toBeNull());
});
