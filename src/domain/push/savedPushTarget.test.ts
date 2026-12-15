import { describe, expect, it } from "vitest";
import { parseSavedCaptureFromSearch } from "./savedPushTarget";

const id = "12345678-1234-4123-8123-123456789abc";
describe("saved capture notification target", () => {
  it("normalizes a saved target without treating its ID as permission to read it", () => {
    expect(parseSavedCaptureFromSearch(`?tab=today&view=saved&capture=${id.toUpperCase()}`)).toEqual({ captureId: id });
  });
  it.each([
    `?tab=me&view=saved&capture=${id}`,
    `?tab=today&view=other&capture=${id}`,
    "?tab=today&view=saved&capture=../../admin",
    "?tab=today&view=saved",
  ])("ignores malformed or unrelated destinations %s", search => {
    expect(parseSavedCaptureFromSearch(search)).toBeNull();
  });
});
