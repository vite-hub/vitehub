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

it("retries plain reads and writes but never replays an increment or a consume after losing its reply", async () => {
  const calls = new Map<string, number>()
  const server = createServer((socket) => {
    socket.on("data", (chunk: Buffer) => {
      for (const match of chunk.toString().matchAll(/^\*\d+\r\n\$\d+\r\n(\w+)\r\n/gm)) {
        const command = match[1]!.toLowerCase()
        if (["get", "set", "eval", "getdel"].includes(command)) {
          const count = (calls.get(command) ?? 0) + 1
          calls.set(command, count)
          if (count === 1) return socket.destroy()
        }
        socket.write(command === "eval" ? ":2\r\n" : command === "getdel" ? "$-1\r\n" : "+OK\r\n")
      }
    })
  }).listen(0, "127.0.0.1")
  await once(server, "listening")
  const { port } = server.address() as AddressInfo
  const driver = createRedisKVDriver({ driver: "redis", base: "visits", url: `redis://127.0.0.1:${port}` })
  try {
    await driver.setItem!("counter", "OK", {})
    await expect(driver.getItem("counter", {})).resolves.toBe("OK")
    await expect(driver.incrementItem!("counter", undefined)).rejects.toThrow()
    await expect(driver.getAndDeleteItem!("counter")).rejects.toThrow()
    expect(Object.fromEntries(calls)).toEqual({ set: 2, get: 2, eval: 1, getdel: 1 })
  }
  finally {
    await driver.dispose?.()
    server.close()
  }
})
