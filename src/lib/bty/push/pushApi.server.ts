import { NextRequest, NextResponse } from "next/server";
import { copyCookiesAndDebug } from "@/lib/supabase/route-client";

export function pushJson(req: NextRequest, base: NextResponse, body: unknown, status = 200) {
  const response = NextResponse.json(body, { status });
  copyCookiesAndDebug(base, response, req, true);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export function validPushMutationOrigin(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  return !origin || origin === req.nextUrl.origin;
}

/** Bound request bytes before JSON parsing; no credentials or payload contents enter diagnostics. */
export async function readPushBody(req: NextRequest): Promise<Record<string, unknown> | null> {
  if (!validPushMutationOrigin(req) || !/^application\/json(?:\s*;|$)/i.test(req.headers.get("content-type") ?? "")) return null;
  if (!req.body) return null;
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.byteLength;
      if (length > 8192) { await reader.cancel(); return null; }
      chunks.push(part.value);
    }
    const bytes = new Uint8Array(length);
    let at = 0;
    for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
    const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch { return null; }
  finally { reader.releaseLock(); }
}
