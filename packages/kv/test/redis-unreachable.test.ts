import { once } from "node:events"
import { createServer, type AddressInfo } from "node:net"

import { expect, it, vi } from "vitest"

import { normalizeKVOptions } from "../src/store-options.ts"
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
  const url = `redis://127.0.0.1:${await closedPort()}`
  const storage = createKVStorage(createRedisKVDriver(normalizeKVOptions({ stores: { default: { driver: "redis", url } } })!.stores!.default!))
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})

  await expect(storage.getItem("visits")).rejects.toThrow("max retries")
  await storage.dispose()

  expect(consoleError).not.toHaveBeenCalled()
  consoleError.mockRestore()
}, 20_000)
