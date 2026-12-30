import { basename, resolve } from "node:path"

import { expect, it } from "vitest"

import { loadPlugin } from "../src/internal/plugin-loader.ts"

it("bounds concurrent reads across skills and keeps every file", async () => {
  let active = 0
  let peak = 0
  const root = resolve("demo")
  const names = Array.from({ length: 96 }, (_, index) => String(index))
  const plugin = await loadPlugin({
    data: root,
    key: "demo",
    processHost: false,
    root,
    files: {
      kind: async path => path.endsWith(".json") ? (basename(path) === "plugin.json" ? "file" : undefined) : "directory",
      list: async () => [],
      listEntries: async path => basename(path) === "skills"
        ? ["one", "two"].map(name => ({ kind: "directory" as const, name }))
        : ["SKILL.md", ...names].map(name => ({ kind: "file" as const, name })),
      realpath: path => path,
      async readFile(path) {
        peak = Math.max(peak, ++active)
        await Promise.resolve()
        active--
        if (basename(path) === "plugin.json") return new TextEncoder().encode('{"$schema":"https://agent-plugins.org/schemas/1.1.0/plugin.schema.json","name":"demo"}')
        return new TextEncoder().encode(`---\nname: ${basename(resolve(path, ".."))}\ndescription: Example skill.\n---\n`)
      },
    },
  })
  expect(plugin.skills.map(skill => skill.files.length)).toEqual([97, 97])
  expect(peak).toBeGreaterThan(1)
  expect(peak).toBeLessThanOrEqual(32)
})
