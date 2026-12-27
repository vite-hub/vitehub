import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { Miniflare } from "miniflare"
import { build } from "vite"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

import { getActiveCloudflareBinding } from "@vite-hub/internal/runtime/cloudflare-env"

import { createDaemonObject, daemonBinding, daemonClassName, startCloudflareDaemons } from "../src/cloudflare.ts"
import { getDaemon } from "../src/runtime.ts"

import type { DaemonRecord } from "../src/store.ts"

it("does not schedule alarms for a disabled Daemon, even after an earlier deployment", async () => {
  const run = vi.fn()
  const daemons = { counter: { instances: 0 as const, run } }
  const id = { toString: () => "counter-id" }
  const storage = {
    get: async (key: string) => key === "name" ? "counter" : { status: "running", restarts: 0, heartbeatAt: Date.now(), state: "123" },
    put: vi.fn(async () => {}),
    getAlarm: async () => null,
    setAlarm: vi.fn(async () => {}),
  }
  const object = createDaemonObject({ id, storage }, { daemons })
  const get = vi.fn(() => object)
  const dispatch = startCloudflareDaemons({ daemons })
  dispatch({ env: { [daemonBinding]: { idFromName: () => id, get } }, context: { waitUntil: () => {} } })
  expect(get).not.toHaveBeenCalled()
  expect(await getDaemon("counter")).toMatchObject({ status: "stopped", state: 123, server: { role: "off" } })

  await object.ensure("counter")
  await object.alarm()
  expect(storage.setAlarm).not.toHaveBeenCalled()
  expect(run).not.toHaveBeenCalled()
})

it.each(["Set READER_TOKEN to turn it on.", ""])("does not run or wake again a Daemon object whose Daemon is off (%j)", async (reason) => {
  const run = vi.fn()
  const daemons = { reader: { disabled: () => reason, run } }
  const storage = {
    get: async (key: string) => key === "name" ? "reader" : undefined,
    put: vi.fn(async () => {}),
    getAlarm: async () => null,
    setAlarm: vi.fn(async () => {}),
  }
  const object = createDaemonObject({ id: { toString: () => "reader-id" }, storage }, { daemons })
  await object.alarm()
  await object.ensure("reader")
  expect(storage.setAlarm).not.toHaveBeenCalled()
  expect(run).not.toHaveBeenCalled()
})

it("does not start the object of a Daemon that is off, and shows why", async () => {
  const info = vi.spyOn(console, "info").mockImplementation(() => {})
  const run = vi.fn()
  const daemons = { reader: { disabled: () => getActiveCloudflareBinding("READER_TOKEN") ? undefined : "Set READER_TOKEN to turn it on.", run } }
  const ensure = vi.fn()
  const get = vi.fn(() => ({ ensure, read: async () => undefined }))
  const waits: Promise<unknown>[] = []
  const dispatch = startCloudflareDaemons({ daemons })
  dispatch({ env: { [daemonBinding]: { idFromName: () => ({ toString: () => "reader-id" }), get } }, context: { waitUntil: promise => void waits.push(promise) } })
  await Promise.all(waits)
  expect(ensure).not.toHaveBeenCalled()
  expect(info).toHaveBeenCalledWith("[vitehub:daemon] reader is off. Set READER_TOKEN to turn it on.")
  expect(await getDaemon("reader")).toMatchObject({ disabled: "Set READER_TOKEN to turn it on.", server: { role: "off" } })
  info.mockRestore()
})

it("waits for the availability decision when inspected on the first event", async () => {
  const gate = Promise.withResolvers<string>()
  const daemons = { reader: { disabled: () => gate.promise, run: vi.fn() } }
  const ensure = vi.fn()
  const get = vi.fn(() => ({ ensure, read: async () => undefined }))
  const waits: Promise<unknown>[] = []
  const dispatch = startCloudflareDaemons({ daemons })
  dispatch({ env: { [daemonBinding]: { idFromName: () => ({ toString: () => "reader-id" }), get } }, context: { waitUntil: promise => void waits.push(promise) } })
  const inspection = getDaemon("reader")
  await new Promise(resolve => setImmediate(resolve))
  gate.resolve("")
  expect(await inspection).toMatchObject({ disabled: "", server: { role: "off" } })
  await Promise.all(waits)
  expect(ensure).not.toHaveBeenCalled()
})

let root: string
let worker: string

const entry = `import { DurableObject } from "cloudflare:workers"
import { getActiveCloudflareBinding } from ${JSON.stringify(resolve(import.meta.dirname, "../../internal/src/runtime/cloudflare-env.ts"))}
import { createDaemonObjectClass } from ${JSON.stringify(resolve(import.meta.dirname, "../src/cloudflare.ts"))}

const counter = {
  async run({ signal, state, onStop }) {
    const saved = await state.get() ?? { starts: 0, stops: 0 }
    if (getActiveCloudflareBinding("DAEMON_TEST") !== "binding") throw new Error("Missing Daemon binding")
    const current = { ...saved, starts: saved.starts + 1 }
    await state.set(current)
    onStop(() => state.set({ ...current, stops: current.stops + 1 }))
    await new Promise(resolve => signal.addEventListener("abort", resolve))
  },
}

export const ${daemonClassName} = createDaemonObjectClass(DurableObject, { daemons: { counter }, alarmMs: 500 })

export default {
  async fetch(request, env) {
    const stub = env.${daemonBinding}.get(env.${daemonBinding}.idFromName("counter"))
    const action = new URL(request.url).pathname
    if (action === "/ensure") await stub.ensure("counter")
    if (action === "/restart") return Response.json(await stub.restart("counter"))
    return Response.json(await stub.read() ?? null)
  },
}
`

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "vitehub-daemon-cloudflare-"))
  await writeFile(join(root, "entry.mjs"), entry)
  await build({
    configFile: false,
    logLevel: "silent",
    root,
    ssr: { noExternal: true, target: "webworker" },
    build: {
      outDir: join(root, "dist"),
      ssr: join(root, "entry.mjs"),
      rolldownOptions: { external: [/^cloudflare:/, /^node:/], output: { entryFileNames: "worker.mjs" } },
    },
  })
  worker = join(root, "dist/worker.mjs")
}, 60_000)

afterAll(async () => {
  await rm(root, { force: true, recursive: true })
})

function start(): Miniflare {
  return new Miniflare({
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    bindings: { DAEMON_TEST: "binding" },
    durableObjects: { [daemonBinding]: { className: daemonClassName, useSQLite: true } },
    durableObjectsPersist: join(root, "persist"),
    modules: true,
    modulesRoot: join(root, "dist"),
    scriptPath: worker,
  })
}

async function record(runtime: Miniflare, path = "/read"): Promise<DaemonRecord | null> {
  return await (await runtime.dispatchFetch(`http://daemon${path}`)).json() as DaemonRecord | null
}

async function until(runtime: Miniflare, check: (record: DaemonRecord | null) => boolean): Promise<DaemonRecord> {
  const deadline = Date.now() + 10_000
  let last: DaemonRecord | null = null
  while (Date.now() < deadline) {
    last = await record(runtime)
    if (check(last)) return last!
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error(`The Daemon record did not change as expected. Last record: ${JSON.stringify(last)}`)
}

const state = (record: DaemonRecord | null) => record?.state === undefined ? undefined : JSON.parse(record.state)

describe("the ViteHubDaemon Durable Object", () => {
  it("runs the Daemon, restarts it with onStop, and starts it again from the alarm after Cloudflare drops it", async () => {
    const first = start()
    try {
      expect(await record(first)).toBeNull()
      await record(first, "/ensure")
      const running = await until(first, current => state(current)?.starts === 1)
      expect(running).toMatchObject({ status: "running", restarts: 0 })

      expect(await (await first.dispatchFetch("http://daemon/restart")).json()).toBe("now")
      const restarted = await until(first, current => state(current)?.starts === 2)
      expect(state(restarted)).toEqual({ starts: 2, stops: 1 })
      expect(restarted.restarts).toBe(1)
    }
    finally {
      await first.dispose()
    }

    const second = start()
    try {
      const resumed = await until(second, current => state(current)?.starts === 3)
      expect(state(resumed)).toEqual({ starts: 3, stops: 1 })
      expect(resumed).toMatchObject({ status: "running", restarts: 2 })
    }
    finally {
      await second.dispose()
    }
  }, 60_000)

  it("preserves a legacy checkpoint across a heartbeat and eviction", async () => {
    const checkpoint = JSON.stringify({ offset: 42 })
    const kv = new Map<string, unknown>([["record", { state: checkpoint, status: "running", restarts: 0 }]])
    let metaWrites = 0
    const state = {
      id: { toString: () => "legacy" },
      storage: {
        async get(key: string) { return kv.get(key) },
        async put(key: string, value: unknown) {
          if (key === "meta") metaWrites++
          kv.set(key, structuredClone(value))
        },
        async getAlarm() { return null },
        async setAlarm() {},
      },
    }
    const options = {
      daemons: { worker: { async run() { await new Promise<void>(() => {}) } } },
      timing: { heartbeatMs: 5 },
    }
    await createDaemonObject(state, options).ensure("worker")
    await vi.waitFor(() => expect(metaWrites).toBeGreaterThan(1))
    expect(await createDaemonObject(state, options).read()).toMatchObject({ state: checkpoint })
  })

  it("caches meta and name in memory so heartbeats do zero storage.get calls and never rewrite state", async () => {
    const kv = new Map<string, unknown>()
    let gets = 0
    let statePuts = 0
    let metaPuts = 0
    let nameGets = 0
    const storage = {
      async get(key: string) {
        gets++
        if (key === "name") nameGets++
        return kv.get(key)
      },
      async put(key: string, value: unknown) {
        if (key === "state") statePuts++
        if (key === "meta") metaPuts++
        kv.set(key, structuredClone(value))
      },
      async getAlarm() { return null },
      async setAlarm() {},
    }
    const bigState = { payload: "x".repeat(60_000) }
    let ready!: () => void
    const started = new Promise<void>(resolve => { ready = resolve })
    const object = createDaemonObject(
      { id: { toString: () => "cached-do" }, storage },
      {
        daemons: {
          worker: {
            async run({ signal, state }) {
              await state.set(bigState)
              ready()
              await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }))
            },
          },
        },
        timing: { heartbeatMs: 5, leaseIntervalMs: 60_000, leaseTtlMs: 120_000 },
      },
    )
    await object.ensure("worker")
    await started
    gets = 0
    statePuts = 0
    metaPuts = 0
    nameGets = 0

    await vi.waitFor(() => expect(metaPuts).toBeGreaterThanOrEqual(5))
    expect(gets).toBe(0)
    expect(statePuts).toBe(0)
    await object.alarm()
    expect(nameGets).toBe(0)
    expect(await object.readMetadata?.()).toMatchObject({ status: "running", restarts: 0 })
    expect(await object.read()).toMatchObject({ status: "running", state: JSON.stringify(bigState) })
    expect(gets).toBe(0)
  })
})
