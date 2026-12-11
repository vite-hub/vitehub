import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"

import { loadConsoleAccount } from "../src/console/runtime/client/project-session.ts"
import { connectSetup, readSetupSession } from "../src/console/runtime/client/setup.ts"
import { initialize, load } from "../src/internal/test-loader.ts"
import { securityHeadersNitroModule } from "../src/security-vite.ts"
import { readViteHubVersion } from "../src/version.ts"

describe("vite-hub deserialization boundaries", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("rejects malformed Console account payloads", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ user: { id: 123 } })))
    await expect(loadConsoleAccount()).rejects.toThrow("The Console account response was not valid.")
  })

  it("rejects malformed Setup session and catalog payloads", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith("/session")) return Response.json({ serverId: 42 })
      return Response.json({})
    }))
    await expect(readSetupSession("/_vitehub/setup")).rejects.toThrow("The Setup session response was not valid.")

    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith("/session")) return Response.json({ serverId: "srv-1", token: "tok-1" })
      return Response.json({ hosts: "not-an-array" })
    }))
    const client = await connectSetup("/_vitehub/setup")
    await expect(client.catalog()).rejects.toThrow("The Setup catalog response was not valid.")
  })

  it("rejects malformed ViteHub test-loader responses", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ unexpected: true })))
    initialize({ server: "http://127.0.0.1:4321" })
    await expect(load("vitehub-test:setup", { conditions: [], format: undefined, importAttributes: {} }, async () => {
      throw new Error("nextLoad should not run")
    })).rejects.toMatchObject({ code: "VITE_HUB_TEST_SERVER_FAILED" })
  })

  it("rejects invalid Vercel config.json in securityHeadersNitroModule", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vitehub-security-"))
    try {
      await writeFile(join(dir, "config.json"), JSON.stringify({ routes: "not-an-array" }), "utf8")
      let compiled: (() => Promise<void>) | undefined
      securityHeadersNitroModule([["X-Test", "1"]])({
        hooks: {
          hook(name, callback) {
            if (name === "compiled") compiled = callback
          },
        },
        options: { baseURL: "/", dev: false, output: { dir, publicDir: join(dir, "public") }, preset: "vercel" },
      })
      await expect(compiled!()).rejects.toThrow()
    }
    finally {
      await rm(dir, { force: true, recursive: true })
    }
  })

  it("reads the validated vite-hub package version", () => {
    expect(readViteHubVersion()).toMatch(/^\d+\.\d+\.\d+/)
  })
})
