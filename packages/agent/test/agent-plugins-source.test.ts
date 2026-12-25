import { files, github } from "@vite-hub/source"
import { expect, it } from "vitest"

import { resolvePluginSource } from "../src/internal/plugin-source.ts"

it("checks the public GitHub source before its first read", () => {
  const options = { repo: "acme/plugin", ref: "0123456789abcdef0123456789abcdef01234567" }
  const source = github(options)
  expect(resolvePluginSource("plugin", options)).toMatchObject({ kind: "source" })
  options.ref = "main"
  expect(resolvePluginSource("plugin", { source })).toMatchObject({ kind: "source" })
  expect(() => resolvePluginSource("plugin", { source: github(options) })).toThrow(expect.objectContaining({ code: "AGENT_PLUGIN_SOURCE_UNPINNED" }))
})

it("accepts static files but rejects unverified loaders", () => {
  const source = files({ "plugin.json": "{}" })
  expect(resolvePluginSource("plugin", { source })).toMatchObject({ kind: "source" })
  const lazy = files({ "plugin.json": async () => "{}" })
  expect(() => resolvePluginSource("plugin", { source: lazy })).toThrow(expect.objectContaining({ code: "AGENT_PLUGIN_SOURCE_UNPINNED" }))
})
