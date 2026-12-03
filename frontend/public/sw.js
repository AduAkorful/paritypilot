self.addEventListener("push", event => {
  if (!event.data) return;
  let notice;
  try { notice = event.data.json(); } catch { return; }
  const title = typeof notice.title === "string" ? notice.title : "ParityPilot update";
  const body = typeof notice.body === "string" ? notice.body : "Open ParityPilot to review this update.";
  const href = typeof notice.href === "string" && notice.href.startsWith("/") && !notice.href.startsWith("//") ? notice.href : "/inbox";
  event.waitUntil(self.registration.showNotification(title, { body, data: { href }, icon: "/icon-192.png", badge: "/icon-192.png" }));
});
self.addEventListener("notificationclick", event => {
  event.notification.close();
  const href = event.notification.data?.href;
  const target = typeof href === "string" && href.startsWith("/") && !href.startsWith("//") ? href : "/inbox";
  event.waitUntil(clients.openWindow(target));
});
