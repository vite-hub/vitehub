import { readFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { expect, it, onTestFinished } from "vitest"
import { chatgpt } from "../src/chatgpt.ts"
import { defineConnection } from "../src/definition.ts"
import { createConnectionsRuntime } from "../src/runtime.ts"
import { createDatabaseConnectionStore } from "../src/store.ts"
import { tempDir } from "./support/fs.ts"
import { openChatGPTFake } from "./support/runtime.ts"
import { TEST_KEY } from "./support/store.ts"

it("keeps pending nonce, registration, host identity and encrypted tokens across database restarts", async () => {
  const directory = await tempDir("chatgpt-store-", resolve(".vitest-tmp"))
  const path = join(directory, "connections.sqlite")
  const fake = await openChatGPTFake()
  let client = createClient({ url: `file:${path}` })
  onTestFinished(() => client.close())
  const runtime = () => createConnectionsRuntime({
    definitions: { chatgpt: defineConnection({ provider: chatgpt({ appName: "Persistent app" }), access: { "agent:assistant": { read: true } } }) },
    store: createDatabaseConnectionStore({ db: drizzle({ client }), encryptionKeys: [TEST_KEY] }),
    fetch: fake.fetch,
  })
  const before = runtime()
  const pending = await before.authorize({ actor: "user:owner", name: "chatgpt", redirectUri: "http://127.0.0.1:1455/callback" })
  const host = (await before.inspect("chatgpt")).chatgpt?.hostId
  client.close()
  client = createClient({ url: `file:${path}` })
  const after = runtime()
  const callback = await fake.callback(pending.url)
  const connected = await after.complete({ actor: "user:owner", state: pending.state, code: callback.searchParams.get("code")!, clientId: callback.searchParams.get("client_id")! })
  expect(connected).toMatchObject({ credential: "chatgpt", account: { email: "test@example.com" }, chatgpt: { hostId: host, plan: "enabled" }, expiresAt: expect.any(Date) })
  client.close()
  client = createClient({ url: `file:${path}` })
  const restarted = runtime()
  expect(await restarted.inspect("chatgpt")).toEqual(connected)
  const returning = await restarted.authorize({ actor: "user:owner", name: "chatgpt", redirectUri: "http://127.0.0.1:54321/callback" })
  expect(new URL(returning.url).searchParams.get("client_id")).toBe(connected.chatgpt?.clientId)
  expect(new URL(returning.url).searchParams.get("ext_agent_host_id")).toBe(host)
  await restarted.revoke({ actor: "user:owner", name: "chatgpt" })
  expect((await restarted.inspect("chatgpt")).chatgpt).toEqual({ ...connected.chatgpt, plan: "disabled" })
  const bytes = await readFile(path)
  expect(bytes.includes("test-access-")).toBe(false)
  expect(bytes.includes("test-refresh-")).toBe(false)
}, 30_000)
