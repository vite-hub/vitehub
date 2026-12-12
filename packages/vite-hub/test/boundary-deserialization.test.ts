import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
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
    vi.unstubAllGlobals()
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

  it("requires a status or error from Setup plan and apply", async () => {
    const fetch = vi.fn(async () => Response.json({ schemaVersion: 1 }))
    fetch.mockResolvedValueOnce(Response.json({ serverId: "srv-1", token: "tok-1" }))
    vi.stubGlobal("fetch", fetch)
    const client = await connectSetup("/_vitehub/setup")
    await expect(client.plan({ action: "add", features: [] })).rejects.toThrow("The Setup plan response was not valid.")
    await expect(client.apply("plan-1")).rejects.toThrow("The Setup apply response was not valid.")
    const error = { code: "CLI_R0003", message: "Setup failed." }
    fetch.mockResolvedValueOnce(Response.json({ error, schemaVersion: 1 }, { status: 400 }))
    await expect(client.apply("plan-1")).resolves.toEqual({ error: { ...error, why: "" } })
    fetch.mockResolvedValueOnce(Response.json({ schemaVersion: 1, status: "applied" }))
    await expect(client.apply("plan-1")).resolves.toEqual({ status: "applied" })
  })

  it.each([{ routes: "not-an-array" }, { routes: [{ headers: { prototype: 1 } }] }])("rejects invalid Vercel config %j", async (config) => {
    await withVercelConfig(config, async (compiled) => {
      await expect(compiled()).rejects.toThrow()
    })
  })

  it("preserves existing Vercel route headers while adding security headers", async () => {
    const route = { src: "/assets/(.*)", headers: { constructor: "a", prototype: "b" } }
    await withVercelConfig({ routes: [route], version: 3 }, async (compiled, file) => {
      await compiled()
      expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
        version: 3,
        routes: [route, { handle: "hit" }, { src: "/(.*)", headers: { "X-Test": "1" }, continue: true }],
      })
    })
  })

  async function withVercelConfig(config: unknown, run: (compiled: () => Promise<void>, file: string) => Promise<void>) {
    const dir = await mkdtemp(join(tmpdir(), "vitehub-security-"))
    try {
      const file = join(dir, "config.json")
      await writeFile(file, JSON.stringify(config), "utf8")
      let compiled: (() => Promise<void>) | undefined
      securityHeadersNitroModule([["X-Test", "1"]])({
        hooks: {
          hook(name, callback) {
            if (name === "compiled") compiled = callback
          },
        },
        options: { baseURL: "/", dev: false, output: { dir, publicDir: join(dir, "public") }, preset: "vercel" },
      })
      await run(compiled!, file)
    }
    finally {
      await rm(dir, { force: true, recursive: true })
    }
  }

  it("reads the validated vite-hub package version", () => {
    expect(readViteHubVersion()).toMatch(/^\d+\.\d+\.\d+/)
  })
})
