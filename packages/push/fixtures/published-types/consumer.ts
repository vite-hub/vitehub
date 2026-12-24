import { push } from "@vite-hub/push"
import { push as client } from "@vite-hub/push/client"
import { hubPush } from "@vite-hub/push/vite"

import type { PushMessage, PushReport } from "@vite-hub/push"
import type { PushStatus } from "@vite-hub/push/client"

export const plugins = hubPush({ auth: true })

const message: PushMessage = { to: { user: "user_1" }, title: "Build finished", url: "/builds/42", ttl: "1h" }
export async function notify(): Promise<PushReport> {
  const [error, report] = await push.send(message)
  if (error) throw error
  return report
}
export const status: Promise<PushStatus> = client.status()
await push.send({ to: { user: "ada", device: "phone" }, data: { build: 42 } })

// @ts-expect-error a message needs a recipient.
await push.send({ title: "Hello" })
// @ts-expect-error a target is a user or a device.
await push.send({ to: { email: "ada@example.com" }, title: "Hello" })
