import { describe, expect, it } from "vitest"
import manifest from "../package.json" with { type: "json" }

const distEntry = new URL("../dist/index.js", import.meta.url)
const env = await import(distEntry.href)

describe("published Env runtime", () => {
  it("publishes one server entry for public and generated imports", async () => {
    expect(manifest.exports["./internal/server"]).toEqual(manifest.exports["./server"])
    expect(await import("@vite-hub/env/internal/server")).toBe(await import("@vite-hub/env/server"))
  })

  it("keeps explicit registries separate from generated app accessors", async () => {
    const server = await import("@vite-hub/env/server")
    expect(server.resolveServerEnv({})).toEqual({})
    await expect(server.loadServerEnv({})).resolves.toEqual({})
    expect(() => env.useServerEnv()).toThrow(expect.objectContaining({ code: "ENV_NOT_GENERATED" }))
  })
})
