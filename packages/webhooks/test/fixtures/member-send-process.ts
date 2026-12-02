// One server process for `member-crash.test.ts`. It connects a member endpoint and sends to it. The test stops this
// process with SIGKILL while the receiver holds the request. With `QUEUE=1`, the Queue is a `wakes` table.
import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"

import { createDrizzleWebhookEndpointStore, createDrizzleWebhookStore, webhooksTables } from "../../src/database.ts"
import { createMemberEndpoint, sendToMemberEndpoint } from "../../src/index.ts"
import { installWebhooks } from "../../src/runtime.ts"

const { DB_FILE, QUEUE, RECEIVER } = process.env
const publicHost = "203.0.113.10"

const client = createClient({ url: `file:${DB_FILE}` })
await client.executeMultiple(`${webhooksTables.join(";\n")};\nCREATE TABLE IF NOT EXISTS wakes (id text NOT NULL, revision integer NOT NULL, delay text NOT NULL);`)
const db = drizzle({ client })

// The endpoint uses a public test address. Its requests go to the local receiver of the test.
const realFetch = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  return realFetch(`${RECEIVER}${url.pathname}${url.search}`, init)
}

installWebhooks({
  webhooks: {},
  store: createDrizzleWebhookStore(db),
  endpoints: createDrizzleWebhookEndpointStore(db),
  ...QUEUE === "1"
    ? { wake: async (wake, options) => {
        await client.execute({ sql: "INSERT INTO wakes VALUES (?, ?, ?)", args: [wake.id, wake.revision, String(options.delay)] })
        return [undefined, undefined] as const
      } }
    : {},
})

const [error] = await createMemberEndpoint({ owner: "user_ana", name: "Thread", kind: "url", url: `https://${publicHost}/hooks/abc`, secret: "whsec_crash", hosts: [publicHost] })
if (error) throw error
await sendToMemberEndpoint("user_ana", { hello: true }, { event: "comments.send", key: "crash" })
