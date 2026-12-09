import { beforeEach, describe, expect, it, vi } from "vitest"

const { createTelegramAdapterFromEnv, postMessage } = vi.hoisted(() => {
  const postMessage = vi.fn(async () => ({ id: "telegram-1" }))
  return { createTelegramAdapterFromEnv: vi.fn<(options: { botToken?: unknown }) => Promise<{ postMessage: typeof postMessage }>>(async () => ({ postMessage })), postMessage }
})
vi.mock("../src/adapters/chat.ts", async importOriginal => ({ ...await importOriginal<typeof import("../src/adapters/chat.ts")>(), createTelegramAdapterFromEnv }))

import { telegram } from "../src/adapters.ts"
import { cleanSecret } from "../src/runtime/values.ts"

beforeEach(() => { vi.clearAllMocks() })

describe("telegram() send", () => {
  it.each(["callback", "resolver"])("resolves %s options before sending", async (shape) => {
    const token = vi.fn(async () => ({ unseal: () => "option-token" }))
    const channel = telegram({
      apiBaseUrl: () => "https://telegram.example",
      apiUrl: { resolve: async () => "https://telegram.example/api" },
      botToken: shape === "callback" ? token : { resolve: token },
      userName: () => "option-bot",
    })

    await expect(channel.send("Build finished.", { recipient: "telegram:123" })).resolves.toEqual({ id: "telegram-1", recipient: "telegram:123" })
    expect(token).toHaveBeenCalledOnce()
    expect(createTelegramAdapterFromEnv).toHaveBeenCalledWith({
      apiBaseUrl: "https://telegram.example",
      apiUrl: "https://telegram.example/api",
      botToken: { unseal: expect.any(Function) },
      userName: "option-bot",
    })
    expect(cleanSecret(createTelegramAdapterFromEnv.mock.lastCall?.[0].botToken)).toBe("option-token")
    expect(postMessage).toHaveBeenCalledWith("telegram:123", { markdown: "Build finished." })
  })
})
