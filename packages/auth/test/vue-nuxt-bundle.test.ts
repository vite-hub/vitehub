import { fileURLToPath } from "node:url"

import { build } from "vite"
import { expect, it } from "vitest"

import type { Rolldown } from "vite"

const plugin = fileURLToPath(new URL("../src/runtime/vue-nuxt.ts", import.meta.url))

it("keeps the composables out of the Nuxt plugin's chunk, so a page without Auth does not download them", async () => {
  const output = await build({
    configFile: false,
    logLevel: "silent",
    build: {
      write: false,
      minify: true,
      lib: { entry: plugin, formats: ["es"], fileName: "plugin" },
      rollupOptions: { external: ["#app", "#vitehub/auth/abilities", "#vitehub/auth/client", "vue", /^better-auth/] },
    },
  }) as Rolldown.RolldownOutput[]
  const chunks = output.flatMap(result => result.output).filter((item): item is Rolldown.OutputChunk => item.type === "chunk")
  const entry = chunks.find(chunk => chunk.isEntry)!
  const composables = chunks.find(chunk => chunk.facadeModuleId?.endsWith("/src/vue.ts"))

  const eager = [entry, ...entry.imports.map(file => chunks.find(chunk => chunk.fileName === file)).filter((chunk): chunk is Rolldown.OutputChunk => Boolean(chunk))]
  const eagerCode = eager.map(chunk => chunk.code).join("\n")

  expect(composables, "the guard loads the composables with a dynamic import").toBeDefined()
  expect(entry.dynamicImports).toContain(composables!.fileName)
  expect(entry.imports).not.toContain(composables!.fileName)
  expect(eagerCode).not.toContain("#vitehub/auth/abilities")
  expect(eagerCode).toContain("AUTH_ACCESS_ROLE_INVALID")
  expect(eagerCode).not.toContain("AUTH_DELETE_ACCOUNT_FAILED")
  expect(composables!.code).not.toContain("AUTH_DELETE_ACCOUNT_FAILED")
  expect(entry.code).not.toMatch(/from\s*"vue"/)
  expect(entry.code.length).toBeLessThan(8_000)
  expect(eagerCode.length, "the eager bundle includes the role diagnostic but not the server catalog").toBeLessThan(12_000)
})
