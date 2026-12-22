import { once } from "node:events"
import { createServer, type AddressInfo } from "node:net"
import { inspect } from "node:util"

import { expect, it, vi } from "vitest"

import { createKVStorage } from "../src/runtime/create-storage.ts"
import createRedisKVDriver from "../src/runtime/redis-driver.ts"

async function closedPort() {
  const server = createServer().listen(0, "127.0.0.1")
  await once(server, "listening")
  const { port } = server.address() as AddressInfo
  server.close()
  await once(server, "close")
  return port
}

it("reports a Redis server that is down only through the rejected call", async () => {
  const port = await closedPort()
  const url = `redis://app:hunter2@127.0.0.1:${port}`
  const storage = createKVStorage(createRedisKVDriver({ driver: "redis", base: "vitehub:kv:default", url }))
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})

  const error = await storage.getItem("visits").catch((error: unknown) => error)
  expect(error).toMatchObject({ code: "KV_REDIS_UNREACHABLE", cause: { code: "ECONNREFUSED" } })
  expect(String(error)).toContain(`127.0.0.1:${port}`)
  expect(inspect(error)).not.toContain("hunter2")
  await expect(storage.setItems([{ key: "visits", value: 1 }])).rejects.toMatchObject({ code: "KV_REDIS_UNREACHABLE" })
  await storage.dispose()

  expect(consoleError).not.toHaveBeenCalled()
  consoleError.mockRestore()
}, 20_000)
