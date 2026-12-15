import { isBuiltin } from "node:module"
import { fileURLToPath } from "node:url"

import { build } from "vite"
import { expect, it } from "vitest"

it("bundles skill definitions for the browser without Node built-ins", async () => {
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
    build: { write: false, lib: { entry: fileURLToPath(import.meta.resolve("vite-hub/skills")), formats: ["es"] } },
  })
  expect([...builtins]).toEqual([])
})
