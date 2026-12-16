"use client";

import { useEffect, useState } from "react";

function localDateTime(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export default function SavedReminderControl({ captureId, locale }: { captureId: string; locale: "en" | "ko" }) {
  const ko = locale === "ko";
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [remindAt, setRemindAt] = useState<string | null>(null);
  const [notifications, setNotifications] = useState<boolean | null>(null);
  const [custom, setCustom] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"time" | "save" | null>(null);
  const [message, setMessage] = useState("");
  const endpoint = `/api/bty/push/saved/${encodeURIComponent(captureId)}/reminder`;

  useEffect(() => {
    if (!open) return;
    let active = true;
    setState("loading");
    void Promise.allSettled([
      fetch(endpoint, { credentials: "include", cache: "no-store" }).then(async response => {
        const data = await response.json();
        if (!response.ok || data?.ok !== true || !(data.remindAt === null || (typeof data.remindAt === "string" && Number.isFinite(Date.parse(data.remindAt))))) throw new Error("unavailable");
        return data as { remindAt: string | null };
      }),
      fetch("/api/bty/push/settings", { credentials: "include", cache: "no-store" }).then(async response => {
        const data = await response.json();
        if (!response.ok || data?.ok !== true) throw new Error("unavailable");
        return data.preferences?.enabled === true && data.preferences?.saved === true && data.currentDeviceRegistered === true;
      }),
    ]).then(([reminder, settings]) => {
      if (!active) return;
      if (reminder.status === "fulfilled") {
        setRemindAt(reminder.value.remindAt);
        setState("ready");
      } else setState("error");
      setNotifications(settings.status === "fulfilled" ? settings.value : null);
    });
    return () => { active = false; };
  }, [endpoint, open]);

  async function schedule(value: string | null) {
    if (busy) return;
    setError(null);
    setMessage("");
    setBusy(true);
    try {
      const response = await fetch(endpoint, {
        method: "POST", credentials: "include", headers: { "content-type": "application/json" },
        body: JSON.stringify({ remindAt: value }),
      });
      const data = await response.json();
      if (!response.ok || data?.ok !== true) { setError(data?.error === "invalid_time" ? "time" : "save"); return; }
      if (value === null ? data.remindAt !== null : typeof data.remindAt !== "string" || !Number.isFinite(Date.parse(data.remindAt))) {
        setError("save");return;
      }
      setRemindAt(data.remindAt ?? null);
      setMessage(value === null ? (ko ? "리마인더를 취소했습니다." : "Reminder cancelled.") : (ko ? "리마인더 시간을 저장했습니다." : "Reminder scheduled."));
    } catch { setError("save"); } finally { setBusy(false); }
  }

  function saveCustom() {
    const chosen = new Date(custom);
    const now = Date.now();
    if (!Number.isFinite(chosen.getTime()) || localDateTime(chosen) !== custom
      || chosen.getTime() <= now || chosen.getTime() > now + 365 * 86400000) { setError("time"); return; }
    void schedule(chosen.toISOString());
  }

  return <div className="mt-1 flex flex-col gap-2" data-testid="saved-reminder">
    <button type="button" className="min-h-11 self-start text-xs text-white/65 hover:text-white/90"
      aria-expanded={open} onClick={() => setOpen(!open)}>
      {ko ? "리마인더" : "Remind me"}
    </button>
    {open ? <div className="flex flex-col gap-3 rounded-lg border border-white/10 p-3">
      {state === "loading" ? <p role="status" className="text-xs text-white/60">{ko ? "불러오는 중…" : "Loading…"}</p> : state === "error" ? <p role="alert" className="text-xs text-white/70">
        {ko ? "리마인더를 불러오지 못했습니다. 닫았다가 다시 열어 주세요." : "Couldn't load the reminder. Close and reopen to try again."}
      </p> : <>
        <p className="text-xs text-white/75" data-testid="saved-reminder-time">{remindAt
          ? `${ko ? "리마인더 시간" : "Reminder set for"} ${new Date(remindAt).toLocaleString(ko ? "ko-KR" : "en-US", {
            year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
          })}` : (ko ? "예약된 리마인더가 없습니다." : "No reminder scheduled.")}</p>
        {notifications !== true ? <p className="text-xs text-white/65" data-testid="saved-reminder-enable">
          {notifications === false ? (ko ? "알림을 받으려면 나에서 BTY 알림을 켜 주세요." : "Enable BTY notifications in Me to receive reminders.")
            : (ko ? "알림 설정을 확인하지 못했습니다." : "Notification settings could not be checked.")}
        </p> : null}
        <div className="flex flex-wrap gap-2">
          <button type="button" className="min-h-11 rounded-lg border border-white/15 px-3 text-xs" disabled={busy}
            onClick={() => void schedule(new Date(Date.now() + 3600000).toISOString())}>{ko ? "1시간 후" : "In 1 hour"}</button>
          <button type="button" className="min-h-11 rounded-lg border border-white/15 px-3 text-xs" disabled={busy}
            onClick={() => { const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1); tomorrow.setHours(9, 0, 0, 0); void schedule(tomorrow.toISOString()); }}>
            {ko ? "내일 오전 9시" : "Tomorrow at 9 AM"}
          </button>
        </div>
        <label className="text-xs text-white/65" htmlFor={`saved-reminder-${captureId}`}>{ko ? "날짜와 시간 선택" : "Choose date and time"}</label>
        <input id={`saved-reminder-${captureId}`} type="datetime-local" className="min-h-11 min-w-0 rounded-lg border border-white/15 bg-transparent px-2 text-sm"
          value={custom} min={localDateTime(new Date(Date.now() + 60000))} max={localDateTime(new Date(Date.now() + 365 * 86400000))}
          onChange={event => { setCustom(event.target.value); setError(null); setMessage(""); }} disabled={busy}/>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="min-h-11 rounded-lg border border-white/15 px-3 text-xs" disabled={busy || !custom} onClick={saveCustom}>
            {busy ? (ko ? "저장 중…" : "Saving…") : (ko ? "리마인더 저장" : "Save reminder")}
          </button>
          {remindAt ? <button type="button" className="min-h-11 px-2 text-xs text-white/60" disabled={busy} onClick={() => void schedule(null)}>
            {ko ? "리마인더 취소" : "Cancel reminder"}
          </button> : null}
        </div>
        {error ? <p role="alert" className="text-xs text-white/75">{error === "time"
          ? (ko ? "지금부터 365일 이내의 미래 시간을 선택해 주세요." : "Choose a future date within the next 365 days.")
          : (ko ? "리마인더를 저장하지 못했습니다. 선택한 시간은 유지했습니다. 다시 시도해 주세요." : "Couldn't save the reminder. Your selected time has been kept. Please try again.")}</p> : null}
        {message ? <p role="status" className="text-xs text-white/70">{message}</p> : null}
      </>}
    </div> : null}
  </div>;
}
