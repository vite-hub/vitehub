import { vi } from "vitest"

import { hostEnv, loadDueDefinitions, prepareHostRuntime } from "./host.ts"

import type { ScheduleCapabilities, ScheduleDriver } from "../../src/internal/capabilities.ts"
import type { ExecuteStaticScheduleOptions } from "../../src/runtime/static.ts"
import type { ScheduleDefinitionRegistry } from "../../src/types.ts"
import type { ScheduleConformanceHost } from "./host.ts"

export function defineStaticHost(options: {
  capabilities: ScheduleCapabilities
  execute: (options: ExecuteStaticScheduleOptions) => Promise<unknown>
  name: Exclude<ScheduleDriver, "process">
}): ScheduleConformanceHost {
  let registry: ScheduleDefinitionRegistry = {}
  const inflight = new Set<Promise<unknown>>()
  return {
    capabilities: options.capabilities,
    fire(at) {
      const wake = (async () => {
        const due = await loadDueDefinitions(registry, at)
        await Promise.allSettled(due.map(({ cron, definition, name }) => options.execute({ cron, definition, name, scheduledAt: at, waitUntil: () => {} })))
      })()
      inflight.add(wake)
      void wake.finally(() => inflight.delete(wake))
    },
    async idle() {
      while (inflight.size > 0) await Promise.allSettled(inflight)
    },
    name: options.name,
    async setup(definitions) {
      hostEnv(options.name)
      registry = prepareHostRuntime(definitions, options.capabilities)
    },
    async teardown() {
      await this.idle()
      vi.unstubAllEnvs()
    },
  }
}
