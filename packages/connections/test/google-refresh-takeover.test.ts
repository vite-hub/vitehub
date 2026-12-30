import { expect, it } from "vitest"

import { connect, createTestRuntime, mailConnection } from "./helpers.ts"
import { deferred } from "./support/fs.ts"
import { AUTH_REVOKE_URL, MAIL_REDIRECT_URI, runtimeWith } from "./support/runtime.ts"
import { openPostgresStore, openSqliteStore } from "./support/store.ts"

import type { ConnectionsRuntime } from "../src/runtime.ts"
import type { ConnectionStore } from "../src/store.ts"

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
const input = { actor: "user:owner", name: "mail" }
const stores = { Postgres: openPostgresStore, SQLite: () => openSqliteStore().store }
const labels = { labels: [{ id: "INBOX" }] }

type Answer = () => Response | Promise<Response>

const granted = (access_token: string, expires_in = 3600): Answer => () => Response.json({ access_token, expires_in, id_token: "account-1", refresh_token: "refresh", scope: "openid mail.modify" })
const list = (runtime: ConnectionsRuntime) => runtime.client("mail", {}).call("mail.labels.list", { userId: "me" })

async function signIn(runtime: ConnectionsRuntime) {
  const { state } = await runtime.authorize({ ...input, redirectUri: MAIL_REDIRECT_URI })
  return await runtime.complete({ actor: input.actor, code: "code", state })
}

async function connectGoogle(store?: ConnectionStore) {
  const mail = mailConnection()
  const definition = { ...mail, provider: { ...mail.provider, tokenEndpoint: GOOGLE_TOKEN_URL } }
  const test = createTestRuntime(definition, store)
  const answers: { exchange: Answer, refresh: Answer, revoke: Answer } = {
    exchange: granted("first-access", 1),
    refresh: granted("refreshed-access"),
    revoke: () => new Response(null, { status: 200 }),
  }
  const refreshes: string[] = []
  const providerFetch: typeof fetch = async (url, init) => {
    if (String(url) === AUTH_REVOKE_URL) return await answers.revoke()
    if (String(url) !== GOOGLE_TOKEN_URL) return await test.provider.fetch(url, init)
    const form = new URLSearchParams(String(init?.body))
    if (form.get("grant_type") !== "refresh_token") return await answers.exchange()
    refreshes.push(form.get("refresh_token")!)
    return await answers.refresh()
  }
  for (const token of ["refreshed-access", "late-access", "new-access"]) test.provider.valid.add(token)
  const worker = () => runtimeWith(test, { definition, fetch: providerFetch })
  const runtime = worker()
  await connect({ ...test, runtime })
  return { answers, now: test.now, refreshes, runtime, store: test.store, worker }
}

function pause(answer: Answer) {
  const entered = deferred()
  const release = deferred()
  return { answer: async () => { entered.resolve(); await release.promise; return await answer() }, entered: entered.promise, release: release.resolve }
}

async function stalledRefresh(store?: ConnectionStore) {
  const google = await connectGoogle(store)
  const stalled = pause(granted("late-access"))
  google.answers.refresh = stalled.answer
  const late = list(google.runtime).then(value => ({ value }), (error: unknown) => ({ error }))
  await stalled.entered
  google.now.value += 60_001
  google.answers.refresh = granted("refreshed-access")
  return { ...google, answerLate: async () => { stalled.release(); return await late } }
}

async function expectSignInWorks({ answers, now, worker }: Awaited<ReturnType<typeof connectGoogle>>) {
  now.value += 60_001
  answers.exchange = granted("new-access")
  await expect(signIn(worker())).resolves.toMatchObject({ status: "connected" })
  await expect(list(worker())).resolves.toEqual(labels)
}

it("repeats a Google refresh after its answer is lost", async () => {
  const google = await connectGoogle()
  google.answers.refresh = () => { throw new TypeError("fetch failed") }
  await expect(list(google.runtime)).rejects.toBeDefined()
  expect(await google.runtime.inspect("mail")).toMatchObject({ status: "connected" })
  google.answers.refresh = granted("refreshed-access")
  await expect(list(google.runtime)).resolves.toEqual(labels)
  expect(google.refreshes).toEqual(["refresh", "refresh"])
})

it("repeats a Google refresh when its token could not be stored", async () => {
  const google = await connectGoogle()
  const replace = google.store.bridge.replace
  google.store.bridge.replace = () => Promise.reject(new Error("Token persistence unavailable"))
  await expect(list(google.runtime)).rejects.toBeDefined()
  google.store.bridge.replace = replace
  await expect(list(google.runtime)).resolves.toEqual(labels)
})

it("retries a stalled Google refresh in the same runtime after lease expiry", async () => {
  const google = await stalledRefresh()
  try {
    await expect(list(google.runtime)).resolves.toEqual(labels)
    expect(google.refreshes).toHaveLength(2)
  }
  finally {
    await google.answerLate()
  }
})

it("refuses a late call after a new Google sign-in", async () => {
  const google = await stalledRefresh()
  google.answers.exchange = granted("new-access")
  await signIn(google.worker())
  await expect(google.answerLate()).resolves.toMatchObject({ error: { code: "CONNECTIONS_UNAVAILABLE" } })
  await expect(list(google.worker())).resolves.toEqual(labels)
})

it("quarantines a Google token when the audit fails after replacement", async () => {
  const google = await connectGoogle()
  const replace = google.store.bridge.replace
  google.store.bridge.replace = async (...args) => {
    await replace(...args)
    throw new Error("Audit unavailable")
  }
  await expect(list(google.runtime)).rejects.toBeDefined()
  expect(await google.runtime.inspect("mail")).toMatchObject({ status: "reauth_required" })
})

it("asks to reconnect when Google rejects the refresh token", async () => {
  const google = await connectGoogle()
  google.answers.refresh = () => Response.json({ error: "invalid_grant" }, { status: 400 })
  await expect(list(google.runtime)).rejects.toMatchObject({ code: "CONNECTIONS_NEEDS_RECONNECT" })
  expect(await google.runtime.inspect("mail")).toMatchObject({ status: "reauth_required" })
})

const takeovers = {
  forget: { run: (runtime: ConnectionsRuntime) => runtime.forget(input), result: { confirmed: true }, step: "revoke", status: "disconnected" },
  refresh: { run: list, result: labels, step: "refresh", status: "connected" },
  revoke: { run: (runtime: ConnectionsRuntime) => runtime.revoke(input), result: { status: "revoked" }, step: "revoke", status: "revoked" },
  "sign-in": { run: signIn, result: { status: "connected" }, step: "exchange", status: "connected" },
} as const

const cases = (["SQLite", "Postgres"] as const).flatMap(database => (["forget", "refresh", "revoke", "sign-in"] as const).flatMap(operation => (["before", "after"] as const).map(moment => ({ database, moment, operation }))))

it.each(cases)("keeps the $operation that took over a stopped refresh when the late answer arrives $moment it ends on $database", async ({ database, moment, operation }) => {
  const google = await stalledRefresh(stores[database]())
  const { result, run, status, step } = takeovers[operation]
  google.answers.exchange = granted("new-access")
  const paused = pause(google.answers[step])
  google.answers[step] = paused.answer
  const taking = run(google.worker())
  await Promise.race([paused.entered, taking])
  if (moment === "before") await google.answerLate()
  paused.release()
  await expect(taking).resolves.toMatchObject(result)
  if (moment === "after") await google.answerLate()
  expect((await google.worker().status("mail")).status).toBe(status)
  if (operation === "sign-in") expect((await google.store.secrets.read("connection/mail"))?.value).toContain("new-access")
  await expectSignInWorks(google)
}, 60_000)

it.each(["SQLite", "Postgres"] as const)("keeps a later sign-in when the refresh that took over failed on %s", async (database) => {
  const google = await stalledRefresh(stores[database]())
  google.answers.refresh = () => { throw new TypeError("fetch failed") }
  await expect(list(google.worker())).rejects.toBeDefined()
  const paused = pause(granted("new-access"))
  google.answers.exchange = paused.answer
  const signedIn = signIn(google.worker())
  await paused.entered
  await google.answerLate()
  paused.release()
  await expect(signedIn).resolves.toMatchObject({ status: "connected" })
  await expectSignInWorks(google)
}, 60_000)

it("answers the call of the stopped refresh with its own token", async () => {
  const google = await stalledRefresh()
  const paused = pause(granted("new-access"))
  google.answers.exchange = paused.answer
  const signedIn = signIn(google.worker())
  await paused.entered
  await expect(google.answerLate()).resolves.toEqual({ value: labels })
  paused.release()
  await signedIn
})
