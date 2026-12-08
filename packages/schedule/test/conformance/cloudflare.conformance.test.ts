import { vi } from "vitest"

import { cloudflareScheduleCapabilities } from "../../src/capabilities.ts"
import { executeStaticSchedule } from "../../src/runtime/execute.ts"
import { executeCloudflareStaticSchedules } from "../../src/runtime/static.ts"
import { hostEnv, loadDueDefinitions, prepareHostRuntime } from "./host.ts"
import { defineScheduleConformanceSuite } from "./spec.ts"

import type { ScheduleDefinitionRegistry } from "../../src/types.ts"

let registry: ScheduleDefinitionRegistry = {}
const inflight = new Set<Promise<unknown>>()

defineScheduleConformanceSuite({
  capabilities: cloudflareScheduleCapabilities,
  fire(at) {
    const wake = (async () => {
      const crons = new Set((await loadDueDefinitions(registry, at)).map(({ cron }) => cron))
      await Promise.allSettled([...crons].map(cron => executeCloudflareStaticSchedules({ cron, scheduledTime: at.getTime() }, { registry, run: executeStaticSchedule })))
    })()
    inflight.add(wake)
    void wake.finally(() => inflight.delete(wake))
  },
  async idle() {
    while (inflight.size > 0) await Promise.allSettled(inflight)
  },
  name: "cloudflare",
  async setup(definitions) {
    hostEnv("cloudflare")
    registry = prepareHostRuntime(definitions, cloudflareScheduleCapabilities)
  },
  async teardown() {
    vi.unstubAllEnvs()
  },
})
