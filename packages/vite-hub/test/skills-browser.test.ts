import { isBuiltin } from "node:module"
import { fileURLToPath } from "node:url"

import { build } from "vite"
import { expect, it } from "vitest"

it.each(["vite-hub/skills", "vite-hub/agent-plugins"])("bundles %s for the browser and Workers without Node built-ins", async (entry) => {
  const builtins = new Set<string>()
  await build({
    configFile: false,
    logLevel: "silent",
    plugins: [{
      name: "skill-imports",
      enforce: "pre",
      resolveId(id) {
        if (isBuiltin(id)) builtins.add(id)
      },
    }],
    build: { write: false, lib: { entry: fileURLToPath(import.meta.resolve(entry)), formats: ["es"] } },
  })
  expect([...builtins]).toEqual([])
})
