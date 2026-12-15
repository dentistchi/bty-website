import { describe, expect, it } from "vitest";
import { trackConfirmationCard, trackDialogCard } from "./trackDialogCard";

describe("Track setup explains required input before submission", () => {
  it.each(["en", "ko"] as const)("%s labels the message and audience as required", locale => {
    const body = trackDialogCard(locale).card.content.body;
    const framing = body.find(field => "id" in field && field.id === "hostFraming");
    const people = body.find(field => "id" in field && field.id === "recipients");
    expect(framing).toMatchObject({
      isRequired: true,
      label: expect.stringContaining(locale === "ko" ? "필수" : "required"),
      errorMessage: expect.any(String),
      placeholder: expect.stringContaining(locale === "ko" ? "확인" : "confirm"),
    });
    expect(people).toMatchObject({
      isRequired: true,
      label: expect.stringContaining(locale === "ko" ? "필수" : "required"),
      errorMessage: expect.any(String),
      "choices.data": { dataset: "graph.microsoft.com/users?scope=currentContext" },
    });
  });

  it.each(["en", "ko"] as const)("%s distinguishes read confirmation from a private written reply", locale => {
    const body = trackDialogCard(locale).card.content.body;
    const mode = body.find(field => "id" in field && field.id === "trackingMode");
    expect(mode).toMatchObject({ choices: [
      { title: locale === "ko" ? "이 내용을 읽었는지 확인받기" : "Confirm they have read this", value: "acknowledgment" },
      { title: locale === "ko" ? "글로 답변받기" : "Ask for a written reply", value: "response" },
    ] });
    expect(body).toContainEqual(expect.objectContaining({
      type: "TextBlock", text: expect.stringContaining(locale === "ko" ? "비공개 대화" : "private conversation"),
    }));
    expect(body).toContainEqual(expect.objectContaining({
      type: "TextBlock", text: locale === "ko" ? "선택한 메시지와 추가 안내가 BTY에서 선택한 사람들에게 공유됩니다."
        : "The selected message and your note will be shared with the people you choose in BTY.",
    }));
    expect(body.find(field => "id" in field && field.id === "hostFraming")).toMatchObject({
      label: locale === "ko" ? "추가 안내 또는 질문 (필수)" : "Your note or question (required)",
    });
  });

  it("keeps a rejected submission editable without losing the message", () => {
    const body = trackDialogCard("en", { trackingMode: "response", hostFraming: "Please reply by tomorrow." }).card.content.body;
    expect(body.find(field => "id" in field && field.id === "hostFraming"))
      .toMatchObject({ value: "Please reply by tomorrow.", isRequired: true });
    expect(body.find(field => "id" in field && field.id === "trackingMode"))
      .toMatchObject({ value: "response" });
    expect(body.find(field => "id" in field && field.id === "recipients"))
      .not.toHaveProperty("value");
  });

  it.each(["en", "ko"] as const)("%s restores recipients after a temporary lookup failure", locale => {
    const recipients = ["33333333-3333-3333-3333-333333333333", "44444444-4444-4444-4444-444444444444"];
    const body = trackDialogCard(locale, {
      trackingMode: "response", hostFraming: "Please review.", recipientOids: recipients,
    }, "Please try again shortly.").card.content.body;
    expect(body.find(field => "id" in field && field.id === "recipients")).toMatchObject({
      value: recipients.join(","),
      choices: [],
      "choices.data": { type: "Data.Query", dataset: "graph.microsoft.com/users?scope=currentContext" },
    });
    expect(body.find(field => "id" in field && field.id === "hostFraming"))
      .toMatchObject({ value: "Please review." });
    expect(body.find(field => "id" in field && field.id === "trackingMode"))
      .toMatchObject({ value: "response" });
  });

  it.each(["en", "ko"] as const)("%s explains preparation or failure without claiming delivery", locale => {
    const scheduled = trackConfirmationCard(1, locale, false, "scheduled");
    const unavailable = trackConfirmationCard(1, locale, false, "unavailable");
    expect(scheduled.card.content.body[2].text).toContain(locale === "ko" ? "준비" : "prepared");
    expect(unavailable.card.content.body[2].text).toContain(locale === "ko" ? "시작하지 못했습니다" : "have not started");
    expect(scheduled.height).toBeGreaterThan(trackConfirmationCard(1, locale).height);
  });
});
