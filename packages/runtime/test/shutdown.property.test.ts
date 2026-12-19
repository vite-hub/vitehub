import fc from "fast-check"
import { describe, expect, it, vi } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { onShutdown, onShutdownRelease } from "../src/internal/shutdown.ts"
import type { ShutdownSignal } from "../src/internal/shutdown.ts"
import { silenceConsole } from "./support/lifecycle.ts"
import { createShutdownHarness, nextTimer } from "./support/shutdown.ts"

const ticks = async (count: number) => {
  for (let tick = 0; tick < count; tick += 1) await Promise.resolve()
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
    silenceConsole("info")
    await fc.assert(fc.asyncProperty(plan.filter(value => value.drains.length + value.releases.length > 0), async (value) => {
      const order: string[] = []
      const { addServerShutdown, app, emitter, exit, runtime } = createShutdownHarness({}, (code) => {
        order.push(`exit ${code}`)
      })
      const addServer = () => addServerShutdown(async () => {
        await ticks(2)
        order.push("server")
      })
      const addApplicationListeners = (count: number) => {
        for (let index = 0; index < count; index += 1) emitter.on("SIGTERM", () => undefined)
      }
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
