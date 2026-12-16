import { NextResponse } from "next/server";
import { getPushConfiguration } from "@/lib/bty/push/pushConfig.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const { enabled, nativeConfigured, webConfigured, webVapidPublicKey } = getPushConfiguration();
  const response = NextResponse.json({ ok: true, enabled, nativeConfigured, webConfigured, webVapidPublicKey });
  response.headers.set("Cache-Control", "no-store");
  return response;
}
