import { describe, expect, it } from "vitest";
import { buildAnnouncementDeepLink, buildAnnouncementInboxDeepLink, parseAnnouncementFromSearch } from "./announcementTarget";
import { decodeShellSubEntityId } from "./btyDestination";
import { BTY_TEAMS_APP_ID, BTY_TEAMS_PERSONAL_TAB_ENTITY_ID, parseTrainingTarget } from "./trainingTarget";
const ID = "12345678-1234-4123-8123-123456789abc";
describe("Track personal app destinations", () => {
  it.each(["recipient", "host"] as const)("preserves the exact %s destination in context and iPhone fallback", role => {
    const url = new URL(buildAnnouncementDeepLink({ announcementId: ID, role })!);
    expect(url.origin).toBe("https://teams.microsoft.com");
    expect(url.pathname).toBe(`/l/entity/${BTY_TEAMS_APP_ID}/${BTY_TEAMS_PERSONAL_TAB_ENTITY_ID}`);
    const query = new URL(url.searchParams.get("webUrl")!).search;
    expect(new URL(url.searchParams.get("webUrl")!).pathname).toBe("/teams");
    const sub = JSON.parse(url.searchParams.get("context")!).subEntityId;
    expect(decodeShellSubEntityId(sub)).toBe(query);
    expect(parseAnnouncementFromSearch(query)).toEqual({ announcementId: ID, role });
    expect(parseTrainingTarget(sub)).toBeNull();
  });
  it.each(["", "other-user", "../123", `${ID}&tab=me`, "https://evil.test"])("refuses malformed announcement %s", announcementId => {
    expect(buildAnnouncementDeepLink({ announcementId, role: "recipient" })).toBeNull();
  });
  it.each(["http://arena.btydaily.com", "https://arena.btydaily.com/elsewhere", "https://name:secret@arena.btydaily.com", "https://arena.btydaily.com?next=evil"])("refuses a non-origin fallback %s", origin => {
    expect(buildAnnouncementDeepLink({ announcementId: ID, role: "recipient", origin })).toBeNull();
    expect(buildAnnouncementInboxDeepLink({ origin })).toBeNull();
  });
  it("ordinary chat has only an inbox destination, with no inferred request or user identity", () => {
    const url = new URL(buildAnnouncementInboxDeepLink()!);
    expect(url.searchParams.get("webUrl")).toBe("https://arena.btydaily.com/teams?tab=today");
    expect(JSON.parse(url.searchParams.get("context")!).subEntityId).toBe("q:tab=today");
  });
  it("role and UUID must both be valid, and canonical ids are lowercase", () => {
    expect(parseAnnouncementFromSearch(`?announcement=${ID}&announcementRole=admin`)).toBeNull();
    expect(parseAnnouncementFromSearch(`?announcement=${ID}`)).toBeNull();
    expect(parseAnnouncementFromSearch(`?announcement=${ID.toUpperCase()}&announcementRole=host`)).toEqual({ announcementId: ID, role: "host" });
  });
});
