import { expect, it } from "vitest"

import { defineConnection } from "../src/definition.ts"
import { ACCESS_TOKEN, connect, createTestRuntime, mailConnection, testProvider } from "./helpers.ts"
import { deferred } from "./support/fs.ts"
import { AUTH_REVOKE_URL, AUTH_TOKEN_URL, connectMail, connectWith, MAIL_REDIRECT_URI, runtimePair, runtimeWith } from "./support/runtime.ts"

it("waits for grant-wide revocation before exchanging a concurrent callback", async () => {
  const test = await connectMail()
  const entered = deferred()
  const release = deferred()
  const providerFetch: typeof fetch = async (input, init) => {
    if (String(input) === AUTH_REVOKE_URL) {
      entered.resolve()
      await release.promise
      test.provider.valid.clear()
    }
    const response = await test.provider.fetch(input, init)
    if (String(input) === AUTH_TOKEN_URL) test.provider.valid.add("reconnected-access")
    return response
  }
  const [first, second] = runtimePair(test, providerFetch)
  const revoking = first.revoke({ actor: "user:owner", name: "mail" })
  await entered.promise
  const reconnecting = connectWith(test, second, { access_token: "reconnected-access", refresh_token: "reconnected-refresh" })
  let exchangesWhileRevoking: number
  try {
    await new Promise(resolve => setTimeout(resolve, 50))
    exchangesWhileRevoking = test.provider.calls.filter(call => call.url === AUTH_TOKEN_URL).length
  }
  finally {
    release.resolve()
  }
  const results = await Promise.allSettled([revoking, reconnecting])
  expect(exchangesWhileRevoking).toBe(1)
  expect(results.map(result => result.status)).toEqual(["fulfilled", "fulfilled"])
  expect(await second.inspect("mail")).toMatchObject({ status: "connected" })
  await expect(second.client("mail", {}).call("mail.labels.list", { userId: "me" })).resolves.toMatchObject({ labels: [{ id: "INBOX" }] })
})

it("keeps an unresolved expired revoke lease after the token revision changes", async () => {
  const test = await connectMail()
  const token = await test.store.secrets.read("connection/mail")
  if (!token?.revision) throw new Error("Expected connected token revision")
  await test.store.refreshLeases.claim({ expiresAt: test.now.value + 10, name: "mail", now: test.now.value, owner: "unresolved-revoke", revision: token.revision })
  await test.store.secrets.replace({ expectedRevision: token.revision, key: "connection/mail", value: token.value })
  test.now.value += 11
  const before = test.provider.calls.length
  await expect(connect(test, { access_token: "new-access" })).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
  expect(test.provider.calls).toHaveLength(before)
  expect(await test.store.refreshLeases.claim({ expiresAt: test.now.value + 100, name: "mail", now: test.now.value, owner: "late-callback", revision: "another-revision" })).toBe("expired")
})

it("waits for callback persistence before revoking its newly issued grant", async () => {
  const test = await connectMail()
  const entered = deferred()
  const release = deferred()
  const providerFetch: typeof fetch = async (input, init) => {
    if (String(input) === AUTH_TOKEN_URL) {
      entered.resolve()
      await release.promise
    }
    return await test.provider.fetch(input, init)
  }
  const [first, second] = runtimePair(test, providerFetch)
  const callback = connectWith(test, first, { access_token: "next-access", refresh_token: "next-refresh" })
  await entered.promise
  const revoking = second.revoke({ actor: "user:owner", name: "mail" })
  let prematureRevokes: number
  try {
    await new Promise(resolve => setTimeout(resolve, 50))
    prematureRevokes = test.provider.calls.filter(call => call.url === AUTH_REVOKE_URL).length
  }
  finally { release.resolve() }
  await Promise.all([callback, revoking])
  expect(prematureRevokes).toBe(0)
  expect(test.provider.calls.at(-1)).toMatchObject({ body: "token=next-refresh", url: AUTH_REVOKE_URL })
  expect(await second.inspect("mail")).toMatchObject({ status: "revoked" })
})

it("retains an unconfirmed revoke lease instead of reconnecting while the provider may still revoke", async () => {
  const test = await connectMail()
  const runtime = runtimeWith(test, {
    fetch: async (input, init) => {
      if (String(input) === AUTH_REVOKE_URL) throw new TypeError("Provider response lost")
      return await test.provider.fetch(input, init)
    },
  })
  await expect(runtime.revoke({ actor: "user:owner", name: "mail" })).rejects.toBeDefined()
  const before = test.provider.calls.length
  test.now.value += 60_001
  await expect(connectWith(test, runtime)).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
  expect(test.provider.calls).toHaveLength(before)
})

const googleRevocationEndpoint = "https://oauth2.googleapis.com/revoke"

const revokeAnswers = [
  { answer: "generic 400 invalid_grant", respond: () => Response.json({ error: "invalid_grant" }, { status: 400 }), outcome: "lease released" },
  { answer: "generic 400 invalid_token", respond: () => Response.json({ error: "invalid_token" }, { status: 400 }), outcome: "lease released" },
  { answer: "Google 400 invalid_grant", endpoint: googleRevocationEndpoint, respond: () => Response.json({ error: "invalid_grant" }, { status: 400 }), outcome: "lease released" },
  { answer: "Google 400 invalid_token", endpoint: googleRevocationEndpoint, respond: () => Response.json({ error: "invalid_token" }, { status: 400 }), outcome: "revoked" },
  { answer: "400 invalid_request", respond: () => Response.json({ error: "invalid_request" }, { status: 400 }), outcome: "lease released" },
  { answer: "401 invalid_client", respond: () => Response.json({ error: "invalid_client" }, { status: 401 }), outcome: "lease released" },
  { answer: "401 invalid_token", respond: () => Response.json({ error: "invalid_token" }, { status: 401 }), outcome: "lease released" },
  { answer: "403", respond: () => new Response(null, { status: 403 }), outcome: "lease released" },
  { answer: "429", respond: () => new Response(null, { status: 429 }), outcome: "lease released" },
  { answer: "408", respond: () => new Response(null, { status: 408 }), outcome: "lease kept" },
  { answer: "503", respond: () => new Response(null, { status: 503 }), outcome: "lease kept" },
  { answer: "a timeout", respond: () => { throw new DOMException("The operation timed out.", "TimeoutError") }, outcome: "lease kept" },
] as const

it.each(revokeAnswers)("after a revoke answered with $answer: $outcome", async (testCase) => {
  const { outcome, respond } = testCase
  const endpoint = "endpoint" in testCase ? testCase.endpoint : AUTH_REVOKE_URL
  const connection = mailConnection()
  const definition = { ...connection, provider: { ...connection.provider, revocationEndpoint: endpoint } }
  const test = await connectMail(definition)
  const credential = await test.store.secrets.read("connection/mail")
  expect(credential).toBeDefined()
  const runtime = runtimeWith(test, {
    definition,
    fetch: async (input, init) => String(input) === endpoint ? respond() : await test.provider.fetch(input, init),
  })
  if (outcome === "revoked") {
    await expect(runtime.revoke({ actor: "user:owner", name: "mail" })).resolves.toMatchObject({ status: "revoked" })
    expect(await test.store.secrets.read("connection/mail")).toMatchObject({ value: JSON.stringify({ revoked: true }) })
  }
  else {
    const revoke = runtime.revoke({ actor: "user:owner", name: "mail" })
    if (testCase.answer === "a timeout") await expect(revoke).rejects.toBeDefined()
    else await expect(revoke).rejects.toMatchObject({ code: "CONNECTIONS_PROVIDER_FAILED" })
    expect(await test.store.secrets.read("connection/mail")).toMatchObject({ value: JSON.stringify({ revoked: true }) })
    expect(await runtime.inspect("mail")).toMatchObject({ status: "revoked" })
  }
  if (outcome === "lease kept") {
    test.now.value += 60_001
    await expect(connectWith(test, runtime)).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
    return
  }
  await connectWith(test, runtime, { access_token: "reconnected-access", refresh_token: "reconnected-refresh" })
  expect(await runtime.inspect("mail")).toMatchObject({ status: "connected" })
})

it("releases a settled rejected callback so a later authorization can succeed", async () => {
  const test = createTestRuntime()
  const { state } = await test.runtime.authorize({ actor: "user:owner", name: "mail", redirectUri: MAIL_REDIRECT_URI })
  await expect(test.runtime.complete({ actor: "user:owner", code: "invalid-code", state })).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
  await connect(test)
  expect(await test.runtime.inspect("mail")).toMatchObject({ status: "connected" })
})

it("quarantines the old grant when callback replacement cannot be persisted", async () => {
  const test = await connectMail()
  const replace = test.store.bridge.replace
  test.store.bridge.replace = () => Promise.reject(new Error("Callback persistence unavailable"))
  await expect(connect(test, { access_token: "rotated-by-callback", refresh_token: "rotated-refresh" })).rejects.toThrow("Callback persistence unavailable")
  test.store.bridge.replace = replace
  expect(await test.runtime.inspect("mail")).toMatchObject({ status: "reauth_required" })
  const before = test.provider.calls.length
  await expect(test.runtime.client("mail", {}).call("mail.labels.list", { userId: "me" })).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
  test.now.value += 60_001
  await expect(connect(test)).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
  expect(test.provider.calls).toHaveLength(before)
})

it("retains the lease when callback exchange returns an unreadable issued grant", async () => {
  const test = await connectMail()
  const runtime = runtimeWith(test, {
    fetch: async (input, init) => String(input) === AUTH_TOKEN_URL ? new Response("truncated token response", { status: 200 }) : await test.provider.fetch(input, init),
  })
  await expect(connectWith(test, runtime)).rejects.toMatchObject({ code: "CONNECTIONS_PROVIDER_FAILED" })
  expect(await runtime.inspect("mail")).toMatchObject({ status: "reauth_required" })
  test.now.value += 60_001
  await expect(connectWith(test, runtime)).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
})

it("disconnects even when provider revocation is unsupported", async () => {
  const test = await connectMail(async () => ({ default: defineConnection({ provider: { ...testProvider(), revocationEndpoint: undefined }, scopes: ["mail.modify"] }) }))
  await expect(test.runtime.revoke({ actor: "user:owner", name: "mail" })).rejects.toMatchObject({ code: "CONNECTIONS_INVALID_DEFINITION" })
  expect(await test.store.secrets.read("connection/mail")).toMatchObject({ value: JSON.stringify({ revoked: true }) })
  expect(await test.runtime.inspect("mail")).toMatchObject({ status: "revoked" })
  expect(test.provider.calls.filter(call => call.url === AUTH_REVOKE_URL)).toEqual([])
})

it.each(["account", "secret read", "state read"] as const)("quarantines a replaced provider grant when callback %s fails", async stage => {
  const provider = testProvider()
  let failAccount = false
  const definition = defineConnection({
    provider: { ...provider, account: response => {
      if (failAccount) throw new Error("Callback account unavailable")
      return provider.account(response)
    } },
    scopes: ["mail.modify"],
  })
  const test = await connectMail(async () => ({ default: definition }))
  const original = await test.store.secrets.read("connection/mail")
  const read = test.store.secrets.read
  const get = test.store.state.get
  const callbackRuntime = runtimeWith(test, {
    definition: async () => ({ default: definition }),
    fetch: async (input, init) => {
      const response = await test.provider.fetch(input, init)
      if (String(input) === AUTH_TOKEN_URL) {
        test.provider.valid.clear()
        test.provider.valid.add("rotated-by-callback")
        failAccount = stage === "account"
        if (stage === "secret read") test.store.secrets.read = async () => { test.store.secrets.read = read; throw new Error("Callback secret read unavailable") }
        if (stage === "state read") test.store.state.get = async () => { test.store.state.get = get; throw new Error("Callback state read unavailable") }
      }
      return response
    },
  })
  try {
    await expect(connectWith(test, callbackRuntime, { access_token: "rotated-by-callback", refresh_token: "rotated-refresh" })).rejects.toThrow("Callback")
  }
  finally { test.store.secrets.read = read; test.store.state.get = get; failAccount = false }
  expect(await test.store.secrets.read("connection/mail")).toEqual(original)
  expect(await callbackRuntime.inspect("mail")).toMatchObject({ status: "reauth_required", account: { id: "account-1" } })
  const before = test.provider.calls.length
  await expect(callbackRuntime.client("mail", {}).call("mail.labels.list", { userId: "me" })).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
  test.now.value += 60_001
  await expect(connectWith(test, callbackRuntime)).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
  expect(test.provider.calls).toHaveLength(before)
})

it.each(["different", "unidentified"] as const)("quarantines a rotated provider grant when its replacement account is %s", async account => {
  const test = await connectMail()
  const original = await test.store.secrets.read("connection/mail")
  const runtime = runtimeWith(test, {
    fetch: async (input, init) => {
      const response = await test.provider.fetch(input, init)
      if (String(input) === AUTH_TOKEN_URL) {
        test.provider.valid.clear()
        test.provider.valid.add("rejected-replacement-access")
      }
      return response
    },
  })
  await expect(connectWith(test, runtime, {
    access_token: "rejected-replacement-access",
    id_token: account === "different" ? "account-2" : undefined,
    refresh_token: "rejected-replacement-refresh",
  })).rejects.toMatchObject({ code: "CONNECTIONS_STATE_CONFLICT" })
  expect(test.provider.valid.has(ACCESS_TOKEN)).toBe(false)
  expect(await test.store.secrets.read("connection/mail")).toEqual(original)
  expect(await runtime.inspect("mail")).toMatchObject({ status: "reauth_required", account: { id: "account-1" } })
  expect(test.provider.calls.filter(call => call.url === AUTH_REVOKE_URL)).toEqual([])
  const before = test.provider.calls.length
  await expect(runtime.client("mail", {}).call("mail.labels.list", { userId: "me" })).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
  test.now.value += 60_001
  await expect(connectWith(test, runtime)).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
  expect(test.provider.calls).toHaveLength(before)
})

it.each(["marker audit", "state write", "marker write", "response body"] as const)("recovers Connection metadata after confirmed revocation and %s failure", async stage => {
  const test = await connectMail()
  const original = await test.store.secrets.read("connection/mail")
  const runtime = runtimeWith(test, {
    fetch: async (input, init) => {
      const response = await test.provider.fetch(input, init)
      if (String(input) === AUTH_REVOKE_URL) {
        test.provider.valid.clear()
        if (stage === "response body") return new Response(new ReadableStream({ start(controller) { controller.error(new TypeError("Revoke response body lost")) } }), { status: 200 })
      }
      return response
    },
  })
  if (stage === "marker audit") {
    const append = test.store.access.append
    test.store.access.append = async event => {
      if (event.action === "replace" && event.outcome === "succeeded") throw new Error("Revoke audit unavailable")
      await append(event)
    }
  }
  if (stage === "state write") {
    const put = test.store.state.putForToken
    test.store.state.putForToken = async (...args) => {
      if (test.provider.valid.has(ACCESS_TOKEN)) return await put(...args)
      test.store.state.putForToken = put
      throw new Error("Revoke state unavailable")
    }
  }
  if (stage === "marker write") test.store.bridge.replace = async () => { throw new Error("Revoke marker unavailable") }
  await expect(runtime.revoke({ actor: "user:owner", name: "mail" })).rejects.toBeDefined()
  expect(test.provider.valid.has(ACCESS_TOKEN)).toBe(false)
  expect(await runtime.inspect("mail")).toMatchObject({ status: stage === "marker write" ? "reauth_required" : "revoked" })
  const current = await test.store.secrets.read("connection/mail")
  if (stage === "marker write") expect(current).toEqual(original)
  else expect(JSON.parse(current!.value)).toEqual({ revoked: true })
  const count = test.provider.calls.length
  const code = stage === "marker write" ? "CONNECTIONS_NEEDS_RECONNECT" : "CONNECTIONS_NOT_CONNECTED"
  await expect(runtime.client("mail", {}).call("mail.labels.list", { userId: "me" })).rejects.toMatchObject({ code })
  expect(test.provider.calls).toHaveLength(count)
})

it("does not quarantine a newer token revision after confirmed revocation of the original grant", async () => {
  const test = await connectMail()
  const original = await test.store.secrets.read("connection/mail")
  const state = await test.store.state.get("mail")
  if (!original?.revision || !state) throw new Error("Expected connected grant")
  test.store.bridge.replace = async (_context, input) => {
    const { revision } = await test.store.secrets.replace({ expectedRevision: input.expectedRevision, key: input.key, value: JSON.stringify({ ...JSON.parse(original.value), accessToken: "new-access", grantId: "new-grant" }) })
    await test.store.state.putForToken(state, revision)
    throw new Error("A newer grant won before the revoke marker was saved")
  }
  await expect(test.runtime.revoke({ actor: "user:owner", name: "mail" })).rejects.toBeDefined()
  const replacement = await test.store.secrets.read("connection/mail")
  expect(replacement?.revision).not.toBe(original.revision)
  expect(JSON.parse(replacement!.value)).toMatchObject({ accessToken: "new-access", grantId: "new-grant" })
  expect(await test.store.state.get("mail")).toEqual(state)
})
