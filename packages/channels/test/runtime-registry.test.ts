import { expect, it, vi } from "vitest"

import { defineChannel } from "../src/index.ts"

it("shares a custom host registry and client cache across Channels instances", async () => {
  const host = await import("../src/server.ts")
  vi.resetModules()
  const consumer = await import("../src/server.ts")
  expect(consumer.useChannel).not.toBe(host.useChannel)

  const definition = defineChannel({ adapter: { kind: "test" } })
  const load = vi.fn(async () => definition)
  const fromHost = host.useChannel("test" as string)
  const fromConsumer = consumer.useChannel("test" as string)

  try {
    host.setChannelRuntimeRegistry({ test: load })
    await expect(consumer.loadChannelDefinition("test")).resolves.toBe(definition)
    load.mockClear()

    const [resultsFromHost, resultsFromConsumer] = await Promise.all([fromHost.loadCapabilities(), fromConsumer.loadCapabilities()])
    expect(resultsFromHost[0]).toBeUndefined()
    expect(resultsFromConsumer[1]).toBe(resultsFromHost[1])
    expect(load).toHaveBeenCalledOnce()

    consumer.setChannelRuntimeRegistry(undefined)
    expect(fromHost.capabilitiesLoaded).toBe(false)
    await expect(host.loadChannelDefinition("test")).resolves.toBeUndefined()
  }
  finally {
    host.setChannelRuntimeRegistry(undefined)
  }
})
