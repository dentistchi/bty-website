import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServer } from "@/lib/supabase-server";
import { authCookieSecureForRequest, expireAuthCookiesHard } from "@/lib/bty/cookies/authCookies";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { revokeCurrentPushBinding } from "@/lib/bty/push/pushBinding.server";
import { PUSH_BINDING_COOKIE } from "@/domain/push/pushTypes";

export const dynamic = "force-dynamic";

async function performLogout(req: NextRequest, redirect: boolean) {
  try {
    const supabase = await getSupabaseServer();
    if (req.cookies.get(PUSH_BINDING_COOKIE)?.value) {
      const identity = await supabase.auth.getUser();
      if (identity.error && identity.error.name !== "AuthSessionMissingError") {
        return NextResponse.json({ ok: false, error: "Logout unavailable" }, { status: 503 });
      }
      if (identity.data.user) {
        const admin = getSupabaseAdmin();
        if (!admin || !await revokeCurrentPushBinding(req, identity.data.user.id, admin)) {
          return NextResponse.json({ ok: false, error: "Logout unavailable" }, { status: 503 });
        }
      }
    }
    const locale = req.nextUrl.searchParams.get("locale") === "ko" ? "ko" : "en";
    const login = new URL(`/${locale}/bty/login`, req.url);
    login.searchParams.set("switch", "1");
    login.searchParams.set("next", `/${locale}/app?tab=me`);
    const res = redirect ? NextResponse.redirect(login, 303) : NextResponse.json({ ok: true }, { status: 200 });
    res.headers.set("Cache-Control", "no-store");
    res.headers.set("Clear-Site-Data", '"cookies"');

    try {
      await supabase.auth.signOut();
    } catch {
      // signOut 실패해도 쿠키 삭제는 계속
    }

    expireAuthCookiesHard(req, res, { secure: authCookieSecureForRequest(req) });
    res.cookies.set(PUSH_BINDING_COOKIE, "", {
      httpOnly: true, secure: authCookieSecureForRequest(req), sameSite: "lax", path: "/", maxAge: 0,
    });
    return res;
  } catch {
    return NextResponse.json({ ok: false, error: "Logout failed" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) { return performLogout(req, false); }
/** Compatibility for existing sign-out links routed here by middleware. */
export async function GET(req: NextRequest) { return performLogout(req, true); }
