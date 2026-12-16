"use client";
import { useCallback, useEffect, useState } from "react";
import type { PushPreferences } from "@/domain/push/pushTypes";
import { enablePushNotifications, pushRuntime, disconnectLocalPushDevice, PUSH_CLIENT_CHANGED } from "@/lib/native/pushNotifications";
const EMPTY: PushPreferences = { enabled: false, saved: false, requests: false, replies: false };
export default function PushNotificationSettings({ locale }: { locale: string }) {
  const ko = locale === "ko";
  const [preferences, setPreferences] = useState<PushPreferences>(EMPTY);
  const [registered, setRegistered] = useState(false);
  const [configured, setConfigured] = useState({ native: false, web: false });
  const [vapid, setVapid] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [runtime, setRuntime] = useState<ReturnType<typeof pushRuntime>>("unsupported");
  const load = useCallback(async () => {
    try {
      const [settings, config] = await Promise.all([fetch("/api/bty/push/settings", { credentials: "include", cache: "no-store" }), fetch("/api/bty/push/config", { credentials: "include", cache: "no-store" })]);
      const s = await settings.json(); const c = await config.json();
      if (!settings.ok || s?.ok !== true || !s.preferences || !config.ok || c?.ok !== true) throw new Error("unavailable");
      setPreferences(s.preferences); setRegistered(s.currentDeviceRegistered === true);
      setConfigured({ native: c.enabled === true && s.configured?.native === true, web: c.enabled === true && s.configured?.web === true });
      setVapid(typeof c.webVapidPublicKey === "string" ? c.webVapidPublicKey : null);
      setLoaded(true);
    } catch { setError(true); }
  }, []);
  useEffect(() => {
    const rt = pushRuntime(); setRuntime(rt);
    if (rt === "teams" || rt === "unsupported" || rt === "install") { setLoaded(true); return; }
    void load();
    const refresh = () => void load();
    window.addEventListener(PUSH_CLIENT_CHANGED, refresh);
    return () => window.removeEventListener(PUSH_CLIENT_CHANGED, refresh);
  }, [load]);
  async function update(next: PushPreferences) {
    setBusy(true); setError(false);
    try {
      const res = await fetch("/api/bty/push/settings", { method: "PUT", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(next) });
      if (!res.ok || (await res.json()).ok !== true) throw new Error("failed");
      setPreferences(next);
    } catch { setError(true); } finally { setBusy(false); }
  }
  async function enable() {
    setBusy(true); setError(false);
    try {
      await enablePushNotifications({ locale: ko ? "ko" : "en", webVapidPublicKey: vapid });
      await update({ enabled: true, saved: true, requests: true, replies: true });
      await load();
    } catch { setError(true); } finally { setBusy(false); }
  }
  async function stopDevice() {
    setBusy(true); setError(false);
    try {
      const res = await fetch("/api/bty/push/devices", { method: "DELETE", credentials: "include" });
      if (!res.ok || (await res.json()).ok !== true) throw new Error("failed");
      await disconnectLocalPushDevice(); setRegistered(false);
    } catch { setError(true); } finally { setBusy(false); }
  }
  if (runtime === "teams") return <p className="text-sm text-white/65">{ko ? "BTY 앱에서 알림을 설정할 수 있습니다." : "Set up notifications in the BTY app."} <a href={`/${ko ? "ko" : "en"}/install`} className="underline">{ko ? "설치 안내" : "Installation options"}</a></p>;
  const available = runtime === "native" ? configured.native : runtime === "web" && configured.web && !!vapid;
  return <section className="flex flex-col gap-3 rounded-2xl border border-white/10 p-4" data-testid="push-settings">
    <h2>{ko ? "BTY 알림" : "BTY notifications"}</h2>
    <p className="text-sm text-white/65">{registered ? (ko ? "이 기기가 연결되어 있습니다." : "This device is connected.") : (ko ? "이 기기는 아직 연결되지 않았습니다." : "This device isn't connected yet.")}</p>
    {runtime === "install" ? <a className="underline" href={`/${ko ? "ko" : "en"}/install`}>{ko ? "iPhone 설치 안내" : "iPhone installation options"}</a> : runtime === "unsupported" ? <p>{ko ? "이 환경에서는 알림을 지원하지 않습니다. 최신 BTY 앱을 이용해 주세요." : "Notifications aren't available here. Use the updated BTY app."}</p> : <>
      {!available && loaded ? <p>{ko ? "알림 발송 서비스를 준비 중입니다." : "Notification delivery isn't configured yet."}</p> : null}
      <button className="min-h-11 rounded-lg border border-[#C9A66B]/50 px-3" type="button" disabled={busy || !loaded || !available} onClick={() => void enable()}>{busy ? (ko ? "처리 중…" : "Working…") : registered ? (ko ? "이 기기 다시 연결" : "Reconnect this device") : (ko ? "이 기기 알림 켜기" : "Enable on this device")}</button>
    </>}
    {registered && loaded ? <>
      {(["enabled", "saved", "requests", "replies"] as const).map(key => <label key={key} className="flex min-h-11 items-center gap-3"><input type="checkbox" checked={preferences[key]} disabled={busy} onChange={e => void update({ ...preferences, [key]: e.target.checked })} />{{ enabled: ko ? "모든 BTY 알림" : "All BTY notifications", saved: ko ? "저장한 항목 리마인더" : "Saved item reminders", requests: ko ? "새 요청" : "New requests", replies: ko ? "새 답변과 대화" : "Replies and conversations" }[key]}</label>)}
      <button type="button" disabled={busy} onClick={() => void stopDevice()} className="min-h-11 underline">{ko ? "이 기기 알림 연결 해제" : "Disconnect this device"}</button>
    </> : null}
    {error ? <p role="alert">{ko ? "알림 설정을 완료하지 못했습니다. iPhone 알림 권한과 연결 상태를 확인해 주세요." : "Notification setup didn't complete. Check notification permission and your connection."}<button type="button" onClick={() => { setError(false); void load(); }} className="ml-3 underline">{ko ? "다시 시도" : "Retry"}</button></p> : null}
  </section>;
}
