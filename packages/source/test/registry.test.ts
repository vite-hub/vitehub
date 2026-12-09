import { afterEach, describe, expect, it } from "vitest"

import { defineSource, file, useSource } from "../src/index.ts"
import { clearSources, registerSources } from "../src/internal/registry.ts"
import { sourcePathError } from "../src/core/errors.ts"

afterEach(() => {
  clearSources()
})

describe("@vite-hub/source registry", () => {
  it("bounds invalid Source paths", () => {
    const error = sourcePathError(`../${"x".repeat(20_000)}`)
    expect(error).toMatchObject({ code: "SOURCE_PATH_INVALID" })
    expect(error.details?.path).toHaveLength(4_096)
  })

  it("registers sources and reads through useSource", async () => {
    registerSources({
      docs: file({ content: "# Docs\n", workspacePath: "README.md" }),
      custom: defineSource({
        name: "custom",
        async getKeys() {
          return ["data.json"]
        },
        async getItem(key) {
          return { key, data: { ok: true } }
        },
      }),
    })

    const docs = useSource("docs")

    await expect(docs.keys()).resolves.toEqual([undefined, ["README.md"]])
    await expect(docs.read("README.md")).resolves.toEqual([undefined, "# Docs\n"])
    await expect(docs.get("README.md")).resolves.toMatchObject([undefined, { mediaType: "text/markdown" }])
    await expect(docs.exists("README.md")).resolves.toEqual([undefined, true])
    await expect(docs.exists("missing.md" as any)).resolves.toEqual([undefined, false])
    await expect(docs.list()).resolves.toEqual([undefined, { items: [{ key: "README.md", type: "file" }], cursor: null }])
    await expect(docs.items()).resolves.toMatchObject([undefined, [{ key: "README.md" }]])
    await expect(useSource("custom").get("data.json")).resolves.toMatchObject([undefined, { data: { ok: true } }])
  })

  it("opens a Source value without a name", async () => {
    await expect(useSource(file({ content: "# Inline\n", workspacePath: "inline.md" })).read("inline.md")).resolves.toEqual([undefined, "# Inline\n"])
  })

  it("reports missing registrations on the first operation", async () => {
    await expect(useSource("missing" as "docs").keys()).resolves.toMatchObject([{ code: "SOURCE_NOT_FOUND", name: "SOURCE_NOT_FOUND" }, undefined])
  })

  it("passes the abort signal to custom Source methods", async () => {
    const controller = new AbortController()
    let receivedSignal: AbortSignal | undefined

    registerSources({
      custom: defineSource({
        name: "custom",
        async getKeys(ctx) {
          receivedSignal = ctx.signal
          return []
        },
        async getItem(key) {
          return { key }
        },
      }),
    })

    await useSource("custom", { signal: controller.signal }).keys()

    expect(receivedSignal).toBe(controller.signal)
  })
})
