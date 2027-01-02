import { expect, it } from "vitest"

import { createTestRuntime, mailConnection } from "./helpers.ts"
import { connectMail } from "./support/runtime.ts"
import { openSqliteStore } from "./support/store.ts"

const redirectUri = "https://app.example.com/_vitehub/connections/callback"

it("returns the same pending Console sign-in when connect repeats before it expires", async () => {
  const test = createTestRuntime(mailConnection())
  const input = { actor: "user:owner", name: "mail", redirectUri, via: "console" } as const
  const first = await test.runtime.authorize(input)
  const second = await test.runtime.authorize(input)
  expect(second).toEqual(first)
  await test.store.authorizations.take(first.state)
  const next = await test.runtime.authorize(input)
  expect(next.state).not.toBe(first.state)
})

it("starts a new Console sign-in after the pending link expires or for another actor or callback", async () => {
  const test = createTestRuntime(mailConnection())
  const input = { actor: "user:owner", name: "mail", redirectUri, via: "console" } as const
  const first = await test.runtime.authorize(input)
  expect((await test.runtime.authorize({ ...input, actor: "user:other" })).state).not.toBe(first.state)
  expect((await test.runtime.authorize({ ...input, redirectUri: "https://other.example.com/_vitehub/connections/callback" })).state).not.toBe(first.state)
  test.now.value = Date.parse(first.expiresAt)
  expect((await test.runtime.authorize(input)).state).not.toBe(first.state)
})

it("does not reuse a link that a CLI sign-in started", async () => {
  const test = createTestRuntime(mailConnection())
  const input = { actor: "user:owner", name: "mail", redirectUri: "http://127.0.0.1:8976/callback" } as const
  const first = await test.runtime.authorize(input)
  expect((await test.runtime.authorize(input)).state).not.toBe(first.state)
})

it("starts a new Console sign-in when the open one is not sealed", async () => {
  const { client, store } = openSqliteStore()
  const { runtime } = await connectMail(undefined, {}, store)
  const input = { actor: "user:owner", name: "mail", redirectUri, via: "console" } as const
  const first = await runtime.authorize(input)
  await client.execute("UPDATE vitehub_connection_authorizations SET verifier = 'from-an-old-release'")
  expect(await runtime.pendingSignIn(input)).toBeUndefined()
  const next = await runtime.authorize(input)
  expect(next.state).not.toBe(first.state)
  expect(await runtime.authorize(input)).toEqual(next)
})
