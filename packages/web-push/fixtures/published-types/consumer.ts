import { webPush } from "@vite-hub/web-push"
import { webPush as client } from "@vite-hub/web-push/client"
import { hubWebPush } from "@vite-hub/web-push/vite"

import type { WebPushMessage, WebPushReport } from "@vite-hub/web-push"
import type { WebPushStatus } from "@vite-hub/web-push/client"

export const plugins = hubWebPush({ auth: true })

const message: WebPushMessage = { to: { user: "user_1" }, title: "Build finished", url: "/builds/42", ttl: "1h" }
export async function notify(): Promise<WebPushReport> {
  const [error, report] = await webPush.send(message)
  if (error) throw error
  return report
}
export const status: Promise<WebPushStatus> = client.status()
await webPush.send({ to: { user: "ada", device: "phone" }, data: { build: 42 } })

// @ts-expect-error a message needs a recipient.
await webPush.send({ title: "Hello" })
// @ts-expect-error a target is a user or a device.
await webPush.send({ to: { email: "ada@example.com" }, title: "Hello" })
