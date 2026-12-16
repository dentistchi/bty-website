/** The selected Teams message that the sender explicitly shares with the Track audience. */
export const SHARED_SOURCE_TEXT_MAX = 16_000;

const object = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};

function decodeEntity(entity: string): string {
  const known: Record<string, string> = {
    amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  };
  const key = entity.slice(1, -1).toLowerCase();
  if (known[key] !== undefined) return known[key]!;
  if (!key.startsWith("#")) return entity;
  const value = key.startsWith("#x") ? Number.parseInt(key.slice(2), 16) : Number.parseInt(key.slice(1), 10);
  return Number.isFinite(value) && value > 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff)
    ? String.fromCodePoint(value) : entity;
}

/**
 * Reads only a verified invoke's selected message, never another conversation or a URL.
 * Output is plain text for React text rendering, not HTML. Long content is refused explicitly;
 * the personal Saved preview limit must never silently cut the announcement being shared.
 */
export function readTrackAnnouncementContent(activity: unknown):
  | { ok: true; text: string | null }
  | { ok: false; reason: "source_too_long" } {
  const body = object(object(object(activity).value).messagePayload).body;
  const content = object(body).content;
  if (typeof content !== "string") return { ok: true, text: null };
  let text = content;
  if (object(body).contentType !== "text") {
    text = text
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
      .replace(/<br\s*\/?>|<\/(?:p|div|li|tr|h[1-6]|blockquote)>/gi, "\n")
      .replace(/<[^>]*>/g, "")
      .replace(/&(?:amp|lt|gt|quot|apos|nbsp|#\d+|#x[0-9a-f]+);/gi, decodeEntity);
  }
  text = text.replace(/\r\n?/g, "\n").split("\n")
    .map(line => line.replace(/[\t \u00a0]+/g, " ").trim())
    .join("\n").replace(/\n{3,}/g, "\n\n").trim();
  if (text.length > SHARED_SOURCE_TEXT_MAX) return { ok: false, reason: "source_too_long" };
  return { ok: true, text: text || null };
}
