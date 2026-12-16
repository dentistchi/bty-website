import { encodeShellSubEntityId } from "./btyDestination";
import { BTY_TEAMS_APP_ID, BTY_TEAMS_PERSONAL_TAB_ENTITY_ID } from "./trainingTarget";

/** A navigation request only. The app still reads this person's owned Track records. */
export type AnnouncementTarget = { announcementId: string; role: "recipient" | "host" };
export type AnnouncementFocusRequest = AnnouncementTarget & { occurrence: number };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_ORIGIN = "https://arena.btydaily.com";

export function parseAnnouncementFromSearch(search: string): AnnouncementTarget | null {
  const params = new URLSearchParams(search);
  const announcementId = params.get("announcement");
  const role = params.get("announcementRole");
  if (!announcementId || !UUID.test(announcementId) || (role !== "recipient" && role !== "host")) return null;
  return { announcementId: announcementId.toLowerCase(), role };
}

function buildShellLink(search: string, origin: string, title: string): string | null {
  let base: URL;
  try { base = new URL(origin); } catch { return null; }
  // A deployment origin, never an arbitrary return path or credential-bearing URL.
  if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash || base.pathname !== "/") return null;
  const subEntityId = encodeShellSubEntityId(search);
  if (!subEntityId) return null;
  const params = new URLSearchParams({
    webUrl: `${base.origin}/teams${search}`,
    label: title.trim().slice(0, 120) || "BTY",
    context: JSON.stringify({ subEntityId }),
    openInMeeting: "false",
  });
  return `https://teams.microsoft.com/l/entity/${BTY_TEAMS_APP_ID}/${BTY_TEAMS_PERSONAL_TAB_ENTITY_ID}?${params}`;
}

/** Both Teams context and iPhone webUrl fallback carry the same, owner-scoped app destination. */
export function buildAnnouncementDeepLink(input: AnnouncementTarget & { origin?: string; title?: string }): string | null {
  const search = `?${new URLSearchParams({ tab: "today", announcement: input.announcementId, announcementRole: input.role })}`;
  const target = parseAnnouncementFromSearch(search);
  if (!target) return null;
  const normalized = `?${new URLSearchParams({ tab: "today", announcement: target.announcementId, announcementRole: target.role })}`;
  return buildShellLink(normalized, input.origin ?? DEFAULT_ORIGIN, input.title ?? "BTY request");
}

/** Ordinary chat text has no trustworthy Track id; send the person to their own inbox. */
export function buildAnnouncementInboxDeepLink(input: { origin?: string; title?: string } = {}): string | null {
  return buildShellLink("?tab=today", input.origin ?? DEFAULT_ORIGIN, input.title ?? "BTY requests");
}
