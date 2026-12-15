"use client";
import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { useAuth } from "@/contexts/AuthContext";
import { isEstablishingSessionPath } from "@/lib/auth/nativeRestoreBoundary";
import { BTY_SHELL_DESTINATION_EVENT } from "@/domain/teams/btyDestination";
import { installPushTapListeners, parsePushTap, pushDestinationPath, pushRuntime, resetPushClientForLogout, syncPushAccount, PUSH_SESSION_CLEARED, type PushTap } from "@/lib/native/pushNotifications";
import type { PushDestination } from "@/domain/push/pushTypes";
const KEY = "bty.push.pending.v1";
function readPending(): PushTap | null {
  try { const data = JSON.parse(sessionStorage.getItem(KEY) ?? "null"); return data && Date.now() - data.at < 3600000 ? parsePushTap(data) : null; } catch { return null; }
}
function storePending(tap: PushTap | null) { try { if (tap) sessionStorage.setItem(KEY, JSON.stringify({ ...tap, at: Date.now() })); else sessionStorage.removeItem(KEY); } catch {} }
export function PushControllerCore({ userId, loading, unreachable, pathname }: { userId: string | null; loading: boolean; unreachable: boolean; pathname: string | null }) {
  const [pending, setPending] = useState<PushTap | null>(null);
  const [error, setError] = useState(false);
  const previousUser = useRef<string | null>(null);
  const locale = pathname?.startsWith("/ko") ? "ko" : "en";
  useEffect(() => {
    if (pushRuntime() === "teams") return;
    const accept = (tap: PushTap) => { storePending(tap); setError(false); setPending(tap); };
    const query = new URLSearchParams(window.location.search);
    const launch = parsePushTap({ notificationId: query.get("notification"), locale: window.location.pathname.startsWith("/ko") ? "ko" : "en" });
    const saved = readPending();
    if (launch ?? saved) accept((launch ?? saved)!);
    const unbind = installPushTapListeners(accept);
    const clear = () => { storePending(null); setPending(null); setError(false); };
    window.addEventListener(PUSH_SESSION_CLEARED, clear);
    return () => { unbind(); window.removeEventListener(PUSH_SESSION_CLEARED, clear); };
  }, []);
  useEffect(() => {
    if (loading || unreachable || isEstablishingSessionPath(pathname) || pushRuntime() === "teams") return;
    if (previousUser.current && previousUser.current !== userId) {
      storePending(null); setPending(null);
      if (!userId) void resetPushClientForLogout();
    }
    previousUser.current = userId;
    void syncPushAccount(userId, locale);
  }, [userId, loading, unreachable, pathname, locale]);
  useEffect(() => {
    if (!pending || !userId || loading || unreachable || isEstablishingSessionPath(pathname) || pushRuntime() === "teams") return;
    let cancelled = false;
    const request = new AbortController();
    const timer = setTimeout(() => request.abort(), 15000);
    void (async () => {
      try {
        const res = await fetch(`/api/bty/push/notifications/${pending.notificationId}`, { credentials: "include", cache: "no-store", signal: request.signal });
        const data = await res.json().catch(() => null) as { ok?: boolean; destination?: PushDestination; locale?: unknown } | null;
        if (cancelled) return;
        const path = res.ok && data?.ok && data.destination ? pushDestinationPath(data.destination, data.locale === "ko" ? "ko" : "en") : null;
        if (!path) { setError(true); storePending(null); setPending(null); return; }
        storePending(null); setPending(null);
        const target = new URL(path, window.location.origin);
        if (window.location.pathname === target.pathname) {
          window.history.replaceState({}, "", path);
          window.dispatchEvent(new Event(BTY_SHELL_DESTINATION_EVENT));
        } else window.location.assign(path);
      } catch { if (!cancelled) setError(true); }
      finally { clearTimeout(timer); }
    })();
    return () => { cancelled = true; clearTimeout(timer); request.abort(); };
  }, [pending, userId, loading, unreachable, pathname]);
  return error ? <div role="status" className="bg-[#0B1F3A] px-4 py-3 text-sm text-white">{locale === "ko" ? "알림을 열지 못했습니다. 현재 계정과 연결 상태를 확인해 주세요." : "This notification couldn't open. Check your account and connection."}{pending ? <button type="button" onClick={() => { setError(false); setPending({ ...pending }); }} className="ml-3 underline">{locale === "ko" ? "다시 시도" : "Retry"}</button> : null}</div> : null;
}
export default function PushController() {
  const { user, loading, unreachable } = useAuth();
  const pathname = usePathname();
  return <PushControllerCore userId={user?.id ?? null} loading={loading} unreachable={unreachable} pathname={pathname} />;
}
