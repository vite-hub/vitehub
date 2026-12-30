/** The service worker of Web Push. Its scope holds no page, so it runs beside a service worker of the app. */
export const workerSource = `self.addEventListener("install", () => self.skipWaiting())

self.addEventListener("push", (event) => {
  const { title, body, tag, url } = event.data.json()
  if (title) event.waitUntil(self.registration.showNotification(title, { body, tag, renotify: Boolean(tag), data: { url } }))
})

self.addEventListener("notificationclick", (event) => {
  event.notification.close()
  const target = new URL(event.notification.data.url ?? "", new URL("../../", self.registration.scope))
  if (target.origin !== self.location.origin) return
  event.waitUntil((async () => {
    const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true })
    const open = pages.find(page => page.url === target.href)
    await (open ? open.focus() : self.clients.openWindow(target.href))
  })())
})
`
