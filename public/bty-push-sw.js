/* BTY notification worker. No fetch handler, offline cache or authenticated response storage. */
const VALID_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
self.addEventListener("push", event => {
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; } catch { /* Still show a visible generic notification. */ }
  const locale = payload && payload.locale === "ko" ? "ko" : "en";
  const id = payload && typeof payload.notificationId === "string" && VALID_ID.test(payload.notificationId) ? payload.notificationId.toLowerCase() : null;
  event.waitUntil(self.registration.showNotification("BTY", {
    body: locale === "ko" ? "BTY에 확인할 내용이 있습니다. 앱에서 열어보세요." : "Something is waiting in BTY. Open the app to view it.",
    icon: "/icons/bty-192.png", badge: "/icons/bty-192.png", lang: locale,
    tag: id ? `bty:${id}` : "bty:notification", data: id ? { notificationId: id } : {},
  }));
});
self.addEventListener("notificationclick", event => {
  event.notification.close();
  const raw = event.notification.data && event.notification.data.notificationId;
  const id = typeof raw === "string" && VALID_ID.test(raw) ? raw.toLowerCase() : null;
  const locale = event.notification.lang === "ko" ? "ko" : "en";
  const path = `/${locale}/app${id ? `?notification=${id}` : "?tab=today"}`;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      let url;
      try { url = new URL(client.url); } catch { continue; }
      if (url.origin !== self.location.origin || !/^\/(en|ko)\/(app|bty\/login)(\/|$)/.test(url.pathname)) continue;
      if (id) client.postMessage({ type: "BTY_PUSH_OPEN", notificationId: id, locale });
      else if ("navigate" in client) await client.navigate(path);
      return client.focus();
    }
    return self.clients.openWindow(path);
  })());
});
