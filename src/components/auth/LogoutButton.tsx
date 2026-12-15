"use client";

import { revokePushBeforeLogout } from "@/lib/native/pushNotifications";
import { useCallback, useState } from "react";
import { usePathname } from "next/navigation";
import { getMessages } from "@/lib/i18n";
import type { Locale } from "@/lib/i18n";
import { clearNativeSession } from "@/lib/native/durableSession";
import { clearAllDeviceDrafts } from "@/lib/bty/foundry/device-draft-store";

export function LogoutButton() {
  const pathname = usePathname() ?? "";
  const locale: Locale = pathname.startsWith("/ko") ? "ko" : "en";
  const label = getMessages(locale).logout;

  const [failed, setFailed] = useState(false);
  const onLogout = useCallback(async () => {
    setFailed(false);
    try { await revokePushBeforeLogout(); } catch { setFailed(true); return; }
    // #20: revoke the Supabase session server-side (auth.signOut) + clear cookies.
    // The old `/bty/logout` path only expired cookies, leaving the Supabase
    // session live so the next OAuth click silently re-authenticated.
    // STEP A2 — clear the iOS Keychain durable session so relaunch after logout
    // requires Google again (no silent restore). No-op on web.
    try {
      const res = await fetch(`/api/auth/logout`, { method: "POST", credentials: "include" });
      if (!res.ok) { setFailed(true); return; }
    } catch {
      setFailed(true); return;
    }
    await clearNativeSession();
    /*
      R4-R5C4A-R1 — the second JS-reachable sign-out. `signOutAccount` (the Me tab) purges
      device-local drafts; this button tears the session down its own way and would otherwise
      leave the previous learner's unfinished private text readable on the device. Best-effort
      and unconditional here: unlike `signOutAccount` this path navigates even when the server
      call failed, so it always ends as a sign-out from the person's point of view.
    */
    clearAllDeviceDrafts();
    window.location.assign(`/${locale}/bty/login`);
  }, [locale]);

  return (
    <><button
      type="button"
      onClick={onLogout}
      className="px-3 py-2 rounded-lg border text-sm hover:bg-gray-50"
    >
      {label}
    </button>{failed ? <p role="alert">{locale === "ko" ? "로그아웃하지 못했습니다. 다시 시도해 주세요." : "Sign out didn’t complete. Please try again."}</p> : null}</>
  );
}

export default LogoutButton;
