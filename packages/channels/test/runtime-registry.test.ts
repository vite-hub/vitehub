import { expect, it, vi } from "vitest"

import { inspectCapabilities } from "@vite-hub/runtime/capabilities"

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

it("only peeks at discovered capabilities when no shared override is installed", async () => {
  const host = await import("../src/server.ts")
  vi.resetModules()
  const consumer = await import("../src/server.ts")
  const name: string = "runtime-registry-webhook"
  const channel = consumer.useChannel(name as string)

  try {
    expect(channel.capabilitiesLoaded).toBe(true)
    expect(inspectCapabilities(channel.capabilities)?.driver).toBe("webhook")

    host.setChannelRuntimeRegistry({ [name]: async () => defineChannel({ adapter: { kind: "test" } }) })
    expect(channel.capabilitiesLoaded).toBe(false)
    const [error] = await channel.loadCapabilities()
    expect(error).toBeUndefined()
    expect(channel.capabilitiesLoaded).toBe(true)
    expect(inspectCapabilities(channel.capabilities)?.driver).toBe("test")

    host.setChannelRuntimeRegistry(undefined)
    expect(inspectCapabilities(channel.capabilities)?.driver).toBe("webhook")
  }
  finally {
    host.setChannelRuntimeRegistry(undefined)
  }
})
