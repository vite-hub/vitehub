import { runWithActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { afterEach, describe, expect, it, vi } from "vitest"

import { consoleRuntimeEnv, readConsoleRuntimeEnv } from "../src/runtime-env.ts"

describe("console runtime env lookup", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it("reads from process env when no Cloudflare env is active", () => {
    vi.stubEnv("VITEHUB_CONSOLE_SECRET", "process-secret")
    expect(readConsoleRuntimeEnv("VITEHUB_CONSOLE_SECRET")).toBe("process-secret")
    expect(consoleRuntimeEnv().VITEHUB_CONSOLE_SECRET).toBe("process-secret")
  })

  it("prefers active Cloudflare Worker string bindings and ignores non-string bindings", async () => {
    vi.stubEnv("VITEHUB_CONSOLE_SECRET", "process-secret")
    vi.stubEnv("VITEHUB_CONSOLE_ALLOW_PRIVATE", "false")

    await runWithActiveCloudflareEnv(
      {
        DB: { prepare() {} },
        VITEHUB_CONSOLE_ALLOW_PRIVATE: "true",
        VITEHUB_CONSOLE_SECRET: "cf-secret",
      },
      async () => {
        expect(readConsoleRuntimeEnv("VITEHUB_CONSOLE_SECRET")).toBe("cf-secret")
        expect(readConsoleRuntimeEnv("VITEHUB_CONSOLE_ALLOW_PRIVATE")).toBe("true")
        expect(readConsoleRuntimeEnv("DB")).toBeUndefined()
        const snapshot = consoleRuntimeEnv()
        expect(snapshot.VITEHUB_CONSOLE_SECRET).toBe("cf-secret")
        expect(snapshot.VITEHUB_CONSOLE_ALLOW_PRIVATE).toBe("true")
        expect(snapshot.DB).toBeUndefined()
      },
    )
  })
})
