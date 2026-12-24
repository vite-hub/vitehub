import { runWithActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { afterEach, expect, it, vi } from "vitest"

import { aws } from "../src/aws.ts"
import { defineConnection } from "../src/definition.ts"
import { installConnectionsRegistry, useConnection } from "../src/runtime/state.ts"

afterEach(() => vi.unstubAllEnvs())

it("calls a federated provider without a Connections key when the Database cannot open", async () => {
  vi.stubEnv("VITEHUB_CONNECTIONS_KEY", "")
  vi.stubEnv("VITEHUB_CONNECTIONS_KEYS", "")
  installConnectionsRegistry({
    default: {
      orders: async () => ({ default: defineConnection({ access: { server: { read: true } }, provider: aws({ binding: "ORDERS_AWS", origins: ["https://sqs.eu-west-1.amazonaws.com"] }) }) }),
    },
    activityRetention: undefined,
    database: () => Promise.reject(new Error("no database connection")),
    docs: undefined,
  })
  const name: string = "orders"
  const [error, response] = await runWithActiveCloudflareEnv({ ORDERS_AWS: { fetch: async () => new Response("ok") } }, () => useConnection(name).fetch("https://sqs.eu-west-1.amazonaws.com/"))
  expect(error).toBeUndefined()
  expect(await response?.text()).toBe("ok")
})
