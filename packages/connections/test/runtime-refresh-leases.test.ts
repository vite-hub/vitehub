import { expect, it, vi } from "vitest"

import { createTestRuntime } from "./helpers.ts"
import { deferred } from "./support/fs.ts"
import { AUTH_TOKEN_URL, connectMail, runtimePair } from "./support/runtime.ts"

it("serializes rotating refresh grants across independent runtimes", async () => {
  const test = await connectMail(undefined, { expires_in: 1 })
  const entered = deferred()
  const release = deferred()
  let refreshCalls = 0
  const providerFetch: typeof fetch = async (input, init) => {
    if (String(input) === AUTH_TOKEN_URL && String(init?.body).includes("grant_type=refresh_token")) {
      if (++refreshCalls > 1) return Response.json({ error: "invalid_grant" }, { status: 400 })
      entered.resolve()
      await release.promise
      test.provider.valid.clear()
      test.provider.valid.add("rotated-access")
      return Response.json({ access_token: "rotated-access", refresh_token: "rotated-refresh", expires_in: 3600 })
    }
    return await test.provider.fetch(input, init)
  }
  const [first, second] = runtimePair(test, providerFetch)
  const calls = Promise.allSettled([
    first.client("mail", {}).call("mail.labels.list", { userId: "me" }),
    second.client("mail", {}).call("mail.labels.list", { userId: "me" }),
  ])
  await entered.promise
  await new Promise(resolve => setTimeout(resolve, 50))
  release.resolve()
  expect((await calls).map(result => result.status)).toEqual(["fulfilled", "fulfilled"])
  expect(refreshCalls).toBe(1)
})

it("requires reconnect after an expired refresh for the same token revision", async () => {
  const test = await connectMail(undefined, { expires_in: 1 })
  const token = await test.store.secrets.read("connection/mail")
  if (!token?.revision) throw new Error("Expected connected token revision")
  await test.store.refreshLeases.claim({ expiresAt: test.now.value + 10, name: "mail", now: test.now.value, owner: "crashed-owner", revision: token.revision })
  const before = test.provider.calls.length
  test.now.value += 11
  await expect(test.runtime.client("mail", {}).call("mail.labels.list", { userId: "me" })).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
  expect(test.provider.calls).toHaveLength(before)
  expect(await test.runtime.inspect("mail")).toMatchObject({ status: "reauth_required" })
})

it("fences release and refuses expired leases even for a newer token revision", async () => {
  const test = createTestRuntime()
  const leases = test.store.refreshLeases
  const first = { expiresAt: 10, name: "mail", now: 0, owner: "first", revision: "old-token" }
  expect(await leases.claim(first)).toBe("acquired")
  expect(await leases.claim({ ...first, owner: "second" })).toBe("busy")
  expect(await leases.claim({ ...first, expiresAt: 30, now: 20, owner: "second" })).toBe("expired")
  const next = { ...first, expiresAt: 30, now: 20, owner: "second", revision: "new-token" }
  expect(await leases.claim(next)).toBe("expired")
  await leases.release("mail", "second")
  expect(await leases.claim({ ...next, owner: "third" })).toBe("expired")
  await leases.release("mail", "first")
  expect(await leases.claim({ ...next, owner: "third" })).toBe("acquired")
})

it("does not reuse a refresh grant when its replacement cannot be persisted", async () => {
  const test = await connectMail(undefined, { expires_in: 1 })
  const replace = test.store.bridge.replace
  test.store.bridge.replace = (context, input) => context.actor.id === "connections" ? Promise.reject(new Error("Token persistence unavailable")) : replace(context, input)
  test.provider.tokenResponses.push({ body: { access_token: "rotated-access", refresh_token: "rotated-refresh", expires_in: 3600 } })
  await expect(test.runtime.client("mail", {}).call("mail.labels.list", { userId: "me" })).rejects.toBeDefined()
  expect(await test.runtime.inspect("mail")).toMatchObject({ status: "reauth_required" })
  const count = test.provider.calls.length
  await expect(test.runtime.client("mail", {}).call("mail.labels.list", { userId: "me" })).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
  expect(test.provider.calls).toHaveLength(count)
})

it("keeps the Connection usable when one lease release fails after a settled refresh", async () => {
  const test = await connectMail(undefined, { expires_in: 1 })
  const release = test.store.refreshLeases.release
  let failures = 1
  test.store.refreshLeases.release = async (name, owner) => {
    if (failures-- > 0) throw new Error("database busy")
    return await release(name, owner)
  }
  test.provider.tokenResponses.push({ body: { access_token: "rotated-access", refresh_token: "rotated-refresh", expires_in: 1 } })
  test.provider.valid.add("rotated-access")
  const call = () => test.runtime.client("mail", {}).call("mail.labels.list", { userId: "me" })
  await call()
  test.now.value += 60_001
  test.provider.tokenResponses.push({ body: { access_token: "second-access", refresh_token: "second-refresh", expires_in: 3600 } })
  test.provider.valid.add("second-access")
  await call()
  expect(await test.runtime.inspect("mail")).toMatchObject({ status: "connected" })
})

it("rechecks connected state and checks token revision without decrypting during proactive refresh", async () => {
  const test = await connectMail(undefined, { expires_in: 1 })
  test.provider.tokenResponses.push({ body: { access_token: "rotated-access", refresh_token: "rotated-refresh", expires_in: 3600 } })
  test.provider.valid.add("rotated-access")
  const stateGet = vi.spyOn(test.store.state, "get")
  const secretRead = vi.spyOn(test.store.secrets, "read")
  const secretInspect = vi.spyOn(test.store.secrets, "inspect")

  await expect(test.runtime.client("mail", {}).call("mail.labels.list", { userId: "me" })).resolves.toEqual({ labels: [{ id: "INBOX" }] })

  expect(stateGet).toHaveBeenCalledTimes(2)
  expect(secretRead).not.toHaveBeenCalled()
  expect(secretInspect).toHaveBeenCalledTimes(1)
})

it("detects a concurrent token revision change via secrets.inspect before calling the provider", async () => {
  const test = await connectMail(undefined, { expires_in: 1 })
  const original = await test.store.secrets.read("connection/mail")
  if (!original?.revision) throw new Error("Expected connected token revision")
  const claim = test.store.refreshLeases.claim
  let replaced = false
  test.store.refreshLeases.claim = async (input) => {
    const result = await claim(input)
    if (!replaced && result === "acquired") {
      replaced = true
      const parsed = JSON.parse(original.value) as Record<string, unknown>
      await test.store.secrets.replace({
        expectedRevision: original.revision!,
        key: "connection/mail",
        value: JSON.stringify({ ...parsed, accessToken: "concurrent-access", expiresAt: test.now.value + 3600_000 }),
      })
    }
    return result
  }
  test.provider.valid.add("concurrent-access")
  const beforeCalls = test.provider.calls.filter(call => call.url === AUTH_TOKEN_URL).length

  await expect(test.runtime.client("mail", {}).call("mail.labels.list", { userId: "me" })).resolves.toEqual({ labels: [{ id: "INBOX" }] })

  expect(test.provider.calls.filter(call => call.url === AUTH_TOKEN_URL)).toHaveLength(beforeCalls)
  expect(test.provider.calls.at(-1)?.headers.get("authorization")).toBe("Bearer concurrent-access")
})

it("does not refresh a grant quarantined before lease acquisition", async () => {
  const test = await connectMail(undefined, { expires_in: 1 })
  const claim = test.store.refreshLeases.claim
  test.store.refreshLeases.claim = async (input) => {
    const state = await test.store.state.get(input.name)
    if (!state) throw new Error("Expected connected state")
    await test.store.state.putForToken({ ...state, status: "reauth_required" }, input.revision)
    return await claim(input)
  }
  const before = test.provider.calls.length
  await expect(test.runtime.client("mail", {}).call("mail.labels.list", { userId: "me" })).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
  expect(test.provider.calls).toHaveLength(before)
})
