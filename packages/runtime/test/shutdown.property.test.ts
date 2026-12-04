import { EventEmitter } from "node:events"

import fc from "fast-check"
import { afterEach, describe, expect, it, vi } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { onShutdown, onShutdownRelease } from "../src/internal/shutdown.ts"

import type { ShutdownApp, ShutdownRuntime, ShutdownSignal } from "../src/internal/shutdown.ts"

afterEach(() => {
  vi.restoreAllMocks()
})

const nextTimer = () => new Promise(resolve => setTimeout(resolve, 0))
const ticks = async (count: number) => {
  for (let tick = 0; tick < count; tick += 1) await Promise.resolve()
}

function host(order: string[]) {
  const emitter = new EventEmitter()
  const exit = vi.fn((code: number) => {
    order.push(`exit ${code}`)
  })
  const runtime: ShutdownRuntime = {
    env: {},
    exit,
    listeners: signal => emitter.listeners(signal),
    off: (signal, listener) => emitter.off(signal, listener),
    on: (signal, listener) => emitter.on(signal, listener),
    release: { name: "node" },
  }
  const app: ShutdownApp = { hooks: { hook: () => undefined } }
  const addServer = () => {
    async function shutdown(_signal: ShutdownSignal) {
      console.info("Stopping server gracefully (property)")
      try {
        await ticks(2)
        order.push("server")
      }
      catch (error) {
        console.info("Graceful shutdown timed out.")
        throw error
      }
    }
    emitter.on("SIGINT", shutdown)
    emitter.on("SIGTERM", shutdown)
  }
  const addApplicationListeners = (count: number) => {
    for (let index = 0; index < count; index += 1) emitter.on("SIGTERM", () => undefined)
  }
  return { addApplicationListeners, addServer, app, emitter, exit, runtime }
}

const plan = fc.record({
  applicationAfter: fc.nat({ max: 2 }),
  applicationBefore: fc.nat({ max: 2 }),
  drains: fc.array(fc.nat({ max: 4 }), { maxLength: 3 }),
  releases: fc.array(fc.nat({ max: 4 }), { maxLength: 3 }),
  serverBeforeViteHub: fc.boolean(),
  signal: fc.constantFrom<ShutdownSignal>("SIGTERM", "SIGINT"),
})

describe("shutdown properties", () => {
  it("drains, then closes the server, then runs each release once, then exits once, whatever the plugin order (#5081, #5937)", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    await fc.assert(fc.asyncProperty(plan.filter(value => value.drains.length + value.releases.length > 0), async (value) => {
      const order: string[] = []
      const { addApplicationListeners, addServer, app, emitter, exit, runtime } = host(order)
      addApplicationListeners(value.applicationBefore)
      if (value.serverBeforeViteHub) addServer()
      value.drains.forEach((delay, index) => onShutdown(app, `drain ${index}`, async () => {
        await ticks(delay)
        order.push(`drain ${index}`)
      }, runtime))
      value.releases.forEach((delay, index) => onShutdownRelease(`release ${index}`, async () => {
        await ticks(delay)
        order.push(`release ${index}`)
      }, runtime))
      if (!value.serverBeforeViteHub) addServer()
      addApplicationListeners(value.applicationAfter)
      await nextTimer()

      emitter.emit(value.signal, value.signal)
      await vi.waitFor(() => expect(exit).toHaveBeenCalled(), { interval: 1, timeout: 300 })

      const server = order.indexOf("server")
      expect(server).toBeGreaterThanOrEqual(0)
      expect(order.filter(step => step === "server")).toHaveLength(1)
      expect(exit).toHaveBeenCalledOnce()
      expect(order.at(-1)).toBe("exit 0")
      value.drains.forEach((_, index) => expect(order.indexOf(`drain ${index}`)).toBeLessThan(server))
      value.releases.forEach((_, index) => {
        expect(order.filter(step => step === `release ${index}`)).toHaveLength(1)
        expect(order.indexOf(`release ${index}`)).toBeGreaterThan(server)
      })
    }), propertyRuns())
  }, 120_000)
})
