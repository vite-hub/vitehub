import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { afterEach, beforeEach, expect, it } from "vitest"

import { viteHubUserData } from "@vite-hub/internal/runtime/user-data"

import { webPushTables } from "../src/database.ts"
import { webPush } from "../src/index.ts"
import { createWebPushHandler, installAppWebPush } from "../src/runtime.ts"
import { subscription } from "./browser.ts"

const app = {}
let client: ReturnType<typeof createClient>
let user: string | undefined
let session: string

beforeEach(async () => {
  user = "ada"
  session = "s1"
  client = createClient({ url: ":memory:" })
  await client.executeMultiple(webPushTables.join(";\n"))
  installAppWebPush(app, { database: () => drizzle({ client }), seal: async (_, value) => `sealed:${String(value)}`, unseal: async (_, value) => [undefined, value.slice(7)] })
})
afterEach(() => client.close())

const handler = createWebPushHandler({ session: async () => user ? { user, session } : null })

function call(method: string, path: string, body?: unknown, headers: Record<string, string> = { origin: "https://example.com" }) {
  return handler.fetch(new Request(`https://example.com/app/_vitehub/web-push/${path}`, { method, headers, ...body ? { body: JSON.stringify(body) } : {} }))
}

it("saves, finds and removes the browser of the signed-in user", async () => {
  const phone = subscription("phone")
  const { publicKey }: { publicKey: string } = await (await call("GET", "subscription")).json()
  expect(publicKey).toHaveLength(87)
  expect((await call("POST", "subscription", { ...phone, expirationTime: null })).status).toBe(204)
  expect(await (await call("POST", "status", { endpoint: phone.endpoint })).json()).toEqual({ saved: true })
  user = "bob"
  expect((await call("DELETE", "subscription", { endpoint: phone.endpoint })).status).toBe(204)
  user = "ada"
  expect(await (await call("POST", "status", { endpoint: phone.endpoint })).json()).toEqual({ saved: true })
  await call("DELETE", "subscription", { endpoint: phone.endpoint })
  expect(await (await call("POST", "status", { endpoint: phone.endpoint })).json()).toEqual({ saved: false })
})

it("asks the browser to subscribe again after a new sign-in", async () => {
  const { endpoint, keys } = subscription("laptop")
  await call("POST", "subscription", { endpoint, keys })
  session = "s2"
  expect(await (await call("POST", "status", { endpoint })).json()).toEqual({ saved: false })
  await call("POST", "subscription", { endpoint, keys })
  expect(await (await call("POST", "status", { endpoint })).json()).toEqual({ saved: true })
})

it("refuses signed-out users, other sites and bodies that are not a subscription", async () => {
  expect((await call("POST", "subscription", subscription("a"), {})).status).toBe(403)
  expect((await call("POST", "subscription", subscription("a"), { origin: "https://evil.example" })).status).toBe(403)
  expect((await call("PUT", "subscription", subscription("a"))).status).toBe(405)
  expect((await call("POST", "subscription", { endpoint: "https://127.0.0.1/", keys: {} })).status).toBe(400)
  expect((await call("POST", "subscription", { endpoint: `https://web.push.apple.com/${"a".repeat(5000)}` })).status).toBe(400)
  user = undefined
  expect((await call("GET", "subscription")).status).toBe(401)
  expect(await (await call("POST", "status", { endpoint: "https://web.push.apple.com/a" })).json()).toEqual({ saved: false })
  const worker = await call("GET", "worker.js")
  expect(worker.headers.get("content-type")).toContain("text/javascript")
})

it("deletes the devices of a deleted user", async () => {
  await webPush.save(subscription("phone"), { user: "ada" })
  await webPush.save(subscription("other"), { user: "bob" })
  await viteHubUserData(app).find(data => data.owner === "web-push")!.delete("ada")
  expect((await client.execute("select user_id from vitehub_web_push_subscriptions")).rows.map(row => row.user_id)).toEqual(["bob"])
})
