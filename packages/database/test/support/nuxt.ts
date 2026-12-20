import { hubDatabase } from "../../src/nuxt.ts"

import type { DatabaseNuxtIntegrationOptions } from "../../src/types.ts"

type HookCallback = (...args: never[]) => Promise<void> | void

export async function setupNuxtDatabase(
  nuxtOptions: Record<string, unknown>,
  moduleOptions?: DatabaseNuxtIntegrationOptions,
) {
  const hooks: Record<string, HookCallback[]> = {}
  await hubDatabase(moduleOptions)(undefined, {
    hook: (event: string, callback: HookCallback) => {
      (hooks[event] ??= []).push(callback)
    },
    options: nuxtOptions,
  })
  async function runHook(event: string, ...args: unknown[]) {
    for (const hook of hooks[event] ?? []) await hook(...(args as never[]))
  }
  return {
    hooks,
    runHook,
    async runNitroConfig<T extends Record<string, unknown>>(config: T): Promise<T> {
      await runHook("nitro:config", config)
      return config
    },
  }
}
