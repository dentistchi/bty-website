import { describe, expect, it } from "vitest";
import { buildPrivatePushPayload } from "./pushPayload";
const id = "11111111-1111-4111-8111-111111111111";
describe("private notification copy", () => {
  it.each(["en", "ko"] as const)("%s does not label an acknowledgment as a written reply", locale => {
    const payload = buildPrivatePushPayload(id, "track_response", locale);
    expect(payload.title).toBe("BTY");
    expect(payload.body).toBe(locale === "ko" ? "BTY 요청에 새 반응이 있습니다." : "Your BTY request has an update.");
    expect(payload.data).toEqual({ notificationId: id, locale });
    expect(Object.keys(payload)).toEqual(["title", "body", "data"]);
  });
});
