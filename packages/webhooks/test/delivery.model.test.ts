import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import fc from "fast-check"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { createDrizzleWebhookEndpointStore, createDrizzleWebhookStore, webhooksTables } from "../src/database.ts"
import { createMemberEndpoint, defineWebhook, disableMemberEndpoint, enableMemberEndpoint, removeMemberEndpoint, sendToMemberEndpoint } from "../src/index.ts"
import { cancelWebhookDelivery, deliverWebhookWake, flushWebhookDelivery, installWebhooks, redeliverWebhookDelivery, sendDynamicWebhook, webhookMaxAttempts } from "../src/runtime.ts"

import type { Client } from "@libsql/client"
import type { WebhookDeliveryState } from "../src/database.ts"
import type { WebhookWake } from "../src/runtime.ts"

type Key = "a" | "b"
type Outcome = 200 | 500 | "network" | "timeout"

type Command =
  | { kind: "send", webhook: "now" | "slow", key: Key }
  | { kind: "member", key: Key }
  | { kind: "run", pick: number }
  | { kind: "answer", pick: number, outcome: Outcome }
  | { kind: "crash", pick: number }
  | { kind: "lapse", pick: number }
  | { kind: "tick", ms: number }
  | { kind: "flush" | "cancel" | "redeliver", pick: number }
  | { kind: "queue", down: boolean }
  | { kind: "endpoint", action: "disable" | "enable" | "replace" }

interface Job { wake: WebhookWake, at: number, runs: number, held: boolean }
interface Post { id: string, body: string, url: string, status?: number, settle: (outcome: Outcome) => void }
interface Actor { job?: Job, wake: boolean, post?: Post, done: Promise<void>, error?: unknown, threw: boolean }
interface Row { id: string, state: WebhookDeliveryState, body: string, revision: number, count: number, attempts: number, dueAt: number, updatedAt: number, sentAt: number | null }

interface World {
  client: Client
  clock: number
  uuid: number
  jobs: Job[]
  actors: Actor[]
  posts: Post[]
  queueDown: boolean
  queueEverDown: boolean
  endpoint: { id: string, url: string, active: boolean }
  generation: number
  extra: Map<string, number>
  exempt: Set<string>
  interrupted: Set<string>
  rows: Map<string, Row>
  reach?: (post: Post) => void
  problems: string[]
}

const day = 24 * 60 * 60 * 1000
const start = Date.UTC(2026, 11, 1)
const owner = "user_ana"
const memberHost = "93.184.216.34"
const terminal: readonly WebhookDeliveryState[] = ["sent", "dead", "cancelled"]
const queueRetryLimit = 3
const jobErrors: readonly unknown[] = ["WEBHOOKS_DELIVERY_FAILED", "WEBHOOKS_WAKE_FAILED"]

const key = fc.constantFrom<Key>("a", "b")
const pick = fc.nat({ max: 7 })
const command: fc.Arbitrary<Command> = fc.oneof(
  { arbitrary: fc.record({ kind: fc.constant("send"), webhook: fc.constantFrom("now", "slow"), key }), weight: 3 },
  { arbitrary: fc.record({ kind: fc.constant("member"), key }), weight: 2 },
  { arbitrary: fc.record({ kind: fc.constant("run"), pick }), weight: 5 },
  { arbitrary: fc.record({ kind: fc.constant("answer"), pick, outcome: fc.constantFrom<Outcome>(200, 500, "network", "timeout") }), weight: 4 },
  { arbitrary: fc.record({ kind: fc.constant("crash"), pick }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant("lapse"), pick }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant("tick"), ms: fc.constantFrom(1_000, 31_000, 71_000, 8 * day, 31 * day) }), weight: 3 },
  { arbitrary: fc.record({ kind: fc.constantFrom("flush", "cancel", "redeliver"), pick }), weight: 2 },
  { arbitrary: fc.record({ kind: fc.constant("queue"), down: fc.boolean() }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant("endpoint"), action: fc.constantFrom("disable", "enable", "replace") }), weight: 1 },
)

function staleClaimCommands(options: { key: Key, wait: boolean, takeOver: Outcome, late: Outcome }): Command[] {
  return [
    { kind: "send", webhook: "slow", key: options.key },
    { kind: "run", pick: 0 },
    { kind: "lapse", pick: 0 },
    ...(options.wait ? [{ kind: "tick", ms: 71_000 } as const] : []),
    { kind: "run", pick: 0 },
    { kind: "run", pick: 0 },
    { kind: "answer", pick: 1, outcome: options.takeOver },
    { kind: "send", webhook: "slow", key: options.key },
    { kind: "run", pick: 0 },
    { kind: "run", pick: 0 },
    { kind: "answer", pick: 0, outcome: options.late },
  ]
}

const staleClaim: fc.Arbitrary<Command[]> = fc.tuple(
  fc.record({ key, wait: fc.boolean(), takeOver: fc.constantFrom<Outcome>(500, "network", "timeout"), late: fc.constantFrom<Outcome>(200, 500, "network", "timeout") }),
  fc.array(command, { maxLength: 20 }),
).map(([options, rest]) => [...staleClaimCommands(options), ...rest])
const commands = fc.oneof(
  { arbitrary: fc.array(command, { minLength: 1, maxLength: 40, size: "max" }), weight: 4 },
  { arbitrary: staleClaim, weight: 1 },
)

let world: World

function fakeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers)
  return new Promise((resolve, reject) => {
    const post: Post = {
      id: headers.get("x-vitehub-delivery") ?? "",
      body: String(init?.body),
      url: String(input instanceof Request ? input.url : input),
      settle: (outcome) => {
        if (typeof outcome === "number") {
          post.status = outcome
          resolve(new Response(null, { status: outcome }))
        }
        else {
          reject(outcome === "timeout" ? new DOMException("late", "TimeoutError") : new TypeError("fetch failed"))
        }
      },
    }
    world.posts.push(post)
    if (world.reach) world.reach(post)
    else world.problems.push(`${post.id} posted outside a step`)
  })
}

async function readRows(client: Client): Promise<Map<string, Row>> {
  const result = await client.execute("SELECT id, state, body, revision, count, attempts, due_at, updated_at, sent_at FROM vitehub_webhook_deliveries")
  return new Map(result.rows.map(row => [String(row.id), {
    id: String(row.id),
    state: String(row.state) as WebhookDeliveryState,
    body: String(row.body),
    revision: Number(row.revision),
    count: Number(row.count),
    attempts: Number(row.attempts),
    dueAt: Number(row.due_at),
    updatedAt: Number(row.updated_at),
    sentAt: row.sent_at === null ? null : Number(row.sent_at),
  }]))
}

function retry(job: Job) {
  job.held = false
  job.runs++
  if (job.runs > queueRetryLimit) {
    world.jobs = world.jobs.filter(other => other !== job)
    if (world.queueEverDown || world.interrupted.has(job.wake.id)) world.exempt.add(job.wake.id)
    return
  }
  job.at = world.clock + 10_000 * 2 ** (job.runs - 1)
}

function finish(actor: Actor) {
  if (!actor.job) {
    if (actor.threw && !actor.wake) world.problems.push(`an operation threw ${String(actor.error)}`)
    return
  }
  if (!actor.threw) {
    world.jobs = world.jobs.filter(job => job !== actor.job)
    return
  }
  if (!jobErrors.includes(Reflect.get(Object(actor.error), "code"))) world.problems.push(`a wake threw ${String(actor.error)}`)
  retry(actor.job)
}

async function step(run: () => Promise<unknown>, job?: Job): Promise<void> {
  const actor: Actor = { job, wake: job !== undefined, threw: false, done: Promise.resolve() }
  const reached = new Promise<void>((resolve) => {
    world.reach = (post) => {
      actor.post = post
      resolve()
    }
  })
  actor.done = run().then(() => {}, (error: unknown) => {
    actor.threw = true
    actor.error = error
  })
  await Promise.race([actor.done, reached])
  world.reach = undefined
  const post = actor.post
  if (!post) return finish(actor)
  if (post.url.includes(memberHost) && (!world.endpoint.active || post.url !== world.endpoint.url)) world.problems.push(`${post.id} posted to a disabled or removed endpoint`)
  const row = (await readRows(world.client)).get(post.id)
  if (row && row.dueAt > world.clock) world.problems.push(`${post.id} posted before it was due`)
  if (world.actors.some(other => other.post?.id === post.id)) world.extra.set(post.id, (world.extra.get(post.id) ?? 0) + 1)
  world.actors.push(actor)
}

function takeActor(index: number): Actor | undefined {
  if (!world.actors.length) return undefined
  return world.actors.splice(index % world.actors.length, 1)[0]
}

async function runJob(index: number) {
  const free = world.jobs.filter(job => !job.held)
  if (!free.length) return
  let due = free.filter(job => job.at <= world.clock)
  if (!due.length) {
    world.clock = Math.min(...free.map(job => job.at))
    due = free.filter(job => job.at <= world.clock)
  }
  const job = due[index % due.length]!
  job.held = true
  await step(() => deliverWebhookWake(job.wake), job)
}

async function apply(command: Command) {
  const caller = { caller: { id: owner } }
  const ids = [...world.rows.keys()].sort()
  const chosen = "pick" in command ? ids[command.pick % Math.max(ids.length, 1)] : undefined
  switch (command.kind) {
    case "send": {
      const body = { n: world.posts.length, at: world.clock }
      return step(() => sendDynamicWebhook(command.webhook, body, { event: "order.paid", key: command.key }))
    }
    case "member":
      return step(() => sendToMemberEndpoint(owner, { at: world.clock }, { event: "comments.send", key: command.key }))
    case "run":
      return runJob(command.pick)
    case "answer": {
      const actor = takeActor(command.pick)
      if (!actor) return
      actor.post?.settle(command.outcome)
      await actor.done
      return finish(actor)
    }
    case "crash": {
      const actor = takeActor(command.pick)
      if (!actor?.post) return
      world.extra.set(actor.post.id, (world.extra.get(actor.post.id) ?? 0) + 1)
      world.interrupted.add(actor.post.id)
      if (actor.job) retry(actor.job)
      return
    }
    case "lapse": {
      const actor = world.actors[command.pick % Math.max(world.actors.length, 1)]
      if (!actor?.job) return
      world.interrupted.add(actor.job.wake.id)
      retry(actor.job)
      actor.job = undefined
      return
    }
    case "tick":
      world.clock += command.ms
      return
    case "flush":
      if (chosen) await step(() => flushWebhookDelivery(chosen, caller))
      return
    case "cancel":
      if (chosen) await step(() => cancelWebhookDelivery(chosen))
      return
    case "redeliver":
      if (chosen) await step(() => redeliverWebhookDelivery(chosen, caller))
      return
    case "queue":
      world.queueDown = command.down
      world.queueEverDown ||= command.down
      return
    case "endpoint":
      if (command.action === "disable") {
        await disableMemberEndpoint(world.endpoint.id)
        world.endpoint.active = false
      }
      else if (command.action === "enable") {
        await enableMemberEndpoint(world.endpoint.id)
        world.endpoint.active = true
      }
      else {
        await removeMemberEndpoint(owner, world.endpoint.id)
        world.endpoint = await createEndpoint()
      }
  }
}

async function check() {
  const rows = await readRows(world.client)
  for (const [id, before] of world.rows) {
    const after = rows.get(id)
    if (!after) {
      const expired = before.state === "dead" ? before.updatedAt < world.clock - 30 * day : before.state !== "pending" && before.state !== "sending" && before.updatedAt < world.clock - 7 * day
      if (!expired) world.problems.push(`${id} was deleted in state ${before.state}`)
      continue
    }
    if (terminal.includes(before.state) && (after.state !== before.state || after.sentAt !== before.sentAt || after.attempts !== before.attempts || after.revision !== before.revision)) {
      world.problems.push(`${id} left ${before.state} for ${after.state}`)
    }
    if (after.revision < before.revision || after.count < before.count) world.problems.push(`${id} lowered its revision or count`)
    if (after.revision === before.revision && after.attempts < before.attempts) world.problems.push(`${id} lowered its attempts`)
  }
  for (const [id, row] of rows) {
    if (row.attempts > webhookMaxAttempts + (world.extra.get(id) ?? 0)) world.problems.push(`${id} has ${row.attempts} attempts`)
    if (row.state === "sent" && world.rows.get(id)?.state !== "sent" && !world.posts.some(post => post.id === id && post.status !== undefined && post.status < 300 && post.body === row.body)) {
      world.problems.push(`${id} is sent, but no answered post carried its body`)
    }
  }
  world.rows = rows
}

async function drain(failures: number) {
  world.queueDown = false
  for (let index = 0; index < 400; index++) {
    const actor = world.actors.shift()
    if (actor) {
      if (actor.post) actor.post.settle((world.rows.get(actor.post.id)?.attempts ?? 0) <= failures ? 500 : 200)
      await actor.done
      finish(actor)
    }
    else if (world.jobs.some(job => !job.held)) {
      await runJob(0)
    }
    else {
      break
    }
    await check()
  }
  for (const row of world.rows.values()) {
    if (!terminal.includes(row.state) && !world.exempt.has(row.id)) world.problems.push(`${row.id} stays ${row.state} after the queue is empty`)
  }
}

async function createEndpoint(): Promise<World["endpoint"]> {
  world.generation++
  const url = `https://${memberHost}/hooks/${world.generation}`
  const [error, endpoint] = await createMemberEndpoint({ owner, name: "Agent", kind: "url", url, secret: "member-secret", hosts: [memberHost] })
  if (error) throw error
  return { id: endpoint.id, url, active: true }
}

async function setup(): Promise<void> {
  const client = createClient({ url: ":memory:" })
  await client.executeMultiple(`${webhooksTables.join(";\n")};`)
  world = { client, clock: start, uuid: 0, jobs: [], actors: [], posts: [], queueDown: false, queueEverDown: false, endpoint: { id: "", url: "", active: false }, generation: 0, extra: new Map(), exempt: new Set(), interrupted: new Set(), rows: new Map(), problems: [] }
  const db = drizzle({ client })
  installWebhooks({
    webhooks: {
      now: defineWebhook({ url: "WEBHOOK_MODEL_URL", secret: "WEBHOOK_MODEL_SECRET" }),
      slow: defineWebhook({ url: "WEBHOOK_MODEL_URL", secret: "WEBHOOK_MODEL_SECRET", debounce: "30s" }),
    },
    store: createDrizzleWebhookStore(db),
    endpoints: createDrizzleWebhookEndpointStore(db),
    wake: async (wake, options) => {
      if (world.queueDown) {
        world.exempt.add(wake.id)
        return [new Error("The Queue is down."), undefined]
      }
      world.jobs.push({ wake, at: world.clock + Number.parseInt(String(options.delay), 10) * 1000, runs: 0, held: false })
      return [undefined, undefined]
    },
  })
  world.endpoint = await createEndpoint()
}

async function runModel(commands: readonly Command[], failures: number): Promise<string[]> {
  await setup()
  try {
    for (const command of commands) {
      await apply(command)
      await check()
      if (world.problems.length) return world.problems
    }
    await drain(failures)
    return world.problems
  }
  finally {
    world.client.close()
  }
}

const staleClaimExamples: [Command[], number][] = ([200, 500] as const).map(late => [staleClaimCommands({ key: "a", wait: true, takeOver: 500, late }), 0])

const { numRuns, seed } = propertyRuns()
const runs = process.env.VITEHUB_PROPERTY_RUNS ? numRuns : 50

beforeAll(() => {
  vi.stubEnv("WEBHOOK_MODEL_URL", "https://example.com/hooks")
  vi.stubEnv("WEBHOOK_MODEL_SECRET", "model-secret")
  vi.stubEnv("VITEHUB_WEBHOOKS_KEY", btoa(String.fromCharCode(...new Uint8Array(32).fill(5))))
  vi.stubGlobal("fetch", fakeFetch)
  vi.spyOn(Date, "now").mockImplementation(() => world.clock)
  vi.spyOn(crypto, "randomUUID").mockImplementation(() => `00000000-0000-4000-8000-${String(++world.uuid).padStart(12, "0")}`)
})

afterAll(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe("webhook deliveries against a model", () => {
  it("keeps terminal states, posts the body it marks sent, bounds attempts, and ends every delivery", async () => {
    await fc.assert(fc.asyncProperty(commands, fc.nat({ max: 5 }), async (list, failures) => {
      expect(await runModel(list, failures)).toEqual([])
    }), { examples: staleClaimExamples, numRuns: runs, seed })
  }, Math.max(60_000, runs * 1_000))
})
