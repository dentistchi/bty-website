import { describe, expect, it } from "vitest";
import { readTrackAnnouncementContent, SHARED_SOURCE_TEXT_MAX } from "./trackAnnouncementContent";

const selected = (content: unknown, contentType?: string) => ({
  value: { messagePayload: { body: { content, contentType } } },
});

describe("the message explicitly shared by a Track sender", () => {
  it("retains paragraph and line boundaries as plain text", () => {
    expect(readTrackAnnouncementContent(selected("<p>First &amp; second</p><p>Next<br>Line &#x1f600;</p>")))
      .toEqual({ ok: true, text: "First & second\nNext\nLine 😀" });
  });
  it("does not apply the 280-character Saved preview limit", () => {
    const text = "Actual announcement. ".repeat(100);
    expect(readTrackAnnouncementContent(selected(text))).toEqual({ ok: true, text: text.trim() });
  });
  it("accepts the full boundary and refuses rather than truncates longer content", () => {
    expect(readTrackAnnouncementContent(selected("x".repeat(SHARED_SOURCE_TEXT_MAX))))
      .toEqual({ ok: true, text: "x".repeat(SHARED_SOURCE_TEXT_MAX) });
    expect(readTrackAnnouncementContent(selected("x".repeat(SHARED_SOURCE_TEXT_MAX + 1))))
      .toEqual({ ok: false, reason: "source_too_long" });
  });
  it("preserves explicit plain text and never treats it as a destination", () => {
    expect(readTrackAnnouncementContent(selected("Use <value> then https://example.test", "text")))
      .toEqual({ ok: true, text: "Use <value> then https://example.test" });
  });
  it("omits scripts/styles and handles empty or malformed payloads without inventing content", () => {
    expect(readTrackAnnouncementContent(selected("<script>secret()</script><style>.x{}</style><p>Message</p>")))
      .toEqual({ ok: true, text: "Message" });
    for (const activity of [null, {}, selected(null), selected(" <p>&nbsp;</p> ")]) {
      expect(readTrackAnnouncementContent(activity)).toEqual({ ok: true, text: null });
    }
  });
});
