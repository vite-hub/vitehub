import { build, createNitro, prepare } from "nitro/builder"
import { nitro as nitroPlugin } from "nitro/vite"
import { createBuilder } from "vite"
import { expect } from "vitest"

import { createScheduleNitroConfig, hubSchedule } from "../../src/vite.ts"

import type { NitroConfig, NitroModule } from "nitro/types"
import type { PluginOption } from "vite"
import type { ScheduleOptions } from "../../src/vite.ts"

export async function buildNitro(config: NitroConfig): Promise<void> {
  const nitro = await createNitro(config)
  try {
    await prepare(nitro)
    await build(nitro)
  }
  finally {
    await nitro.close()
  }
}

export async function buildScheduleNitroApp(options: {
  extraModules?: NitroModule[]
  extraPlugins?: PluginOption[]
  integration: "nitro" | "vite"
  nitroOptions: NitroConfig
  root: string
  scheduleOptions: Parameters<typeof createScheduleNitroConfig>[0]
}): Promise<void> {
  if (options.integration === "vite") {
    const builder = await createBuilder({
      configFile: false,
      logLevel: "silent",
      plugins: [hubSchedule(options.scheduleOptions as ScheduleOptions), ...(options.extraPlugins ?? []), nitroPlugin(options.nitroOptions)],
      root: options.root,
    })
    await builder.buildApp()
    return
  }
  const config = await createScheduleNitroConfig(options.scheduleOptions)
  expect(config).not.toBeNull()
  await buildNitro({
    ...options.nitroOptions,
    modules: [...config!.modules as NonNullable<NitroConfig["modules"]>, ...(options.extraModules ?? [])],
    plugins: [...config!.plugins as string[], ...(options.nitroOptions.plugins ?? [])],
  })
}
