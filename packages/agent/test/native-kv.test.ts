import { afterEach, beforeEach, expect, it, vi } from "vitest"

vi.mock("@vite-hub/kv", () => { throw new Error("KV is not configured") })

beforeEach(() => vi.resetModules())
afterEach(async () => { (await import("@vite-hub/channels/server/internal")).installChannelKV(undefined) })

function storage() {
  const values = new Map<string, unknown>()
  const module = {
    kv: {
      get: async (key: string) => [null, values.get(key)],
      set: async (key: string, value: unknown) => { values.set(key, value); return [null] },
      delete: async (key: string) => { values.delete(key); return [null] },
    },
  }
  return { values, module }
}

it.each(["replacement", "removal"])("updates connector storage after KV %s, including an already used connector", async (reload) => {
  const { installChannelKV } = await import("@vite-hub/channels/server/internal")
  const { slack } = await import("../src/channels.ts")
  const first = storage()
  const second = storage()
  installChannelKV(first.module as never)
  let sent = 0
  const postMessage = vi.fn(async () => ({ id: String(++sent) }))
  const connector = slack({ adapter: { postMessage } as never })
  const options = { recipient: "slack:C123", idempotencyKey: "same-event" }
  await connector.send("First", options)
  expect(first.values.size).toBe(1)

  installChannelKV(reload === "replacement" ? second.module as never : undefined)
  if (reload === "replacement") {
    await expect(connector.send("Second", options)).resolves.toMatchObject({ id: "2" })
    expect(second.values.size).toBe(1)
    expect(postMessage).toHaveBeenCalledTimes(2)
  }
  else {
    await expect(connector.send("Second", options)).rejects.toThrow("requires @vite-hub/kv to be installed and configured")
    expect(postMessage).toHaveBeenCalledOnce()
  }
})
