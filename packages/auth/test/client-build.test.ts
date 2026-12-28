import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { describe, expect, it } from "vitest"
import { build } from "vite"
import type { Plugin, Rollup } from "vite"

import { hubAuth } from "../src/vite.ts"
import { tempDir, writeAuthFile, writeFiles } from "./support/temp-dir.ts"

const srcRoot = fileURLToPath(new URL("../src/", import.meta.url))

const entries = {
  react: { module: "react.ts", use: "export const client = authClient" },
  svelte: { module: "svelte.svelte.ts", use: "export const client = authClient" },
  vue: { module: "vue.ts", use: "export const client = authClient" },
} as const

const clientFiles = {
  none: {},
  "auth.client.ts": { "auth.client.ts": "export default { basePath: '/from-client-file' }\n" },
  "auth.client.ts and auth.client.extend.ts": {
    "auth.client.ts": "export default { basePath: '/from-client-file' }\n",
    "auth.client.extend.ts": `import { extendAuthClient } from ${JSON.stringify(join(srcRoot, "client-extension.ts"))}\nexport default extendAuthClient({ plugins: [{ id: 'from-extension' }] })\n`,
  },
} as const

const stubSvelteComponents: Plugin = {
  name: "stub-svelte-components",
  enforce: "pre",
  resolveId: { filter: { id: /\.svelte$/ }, handler: id => `\0${id}` },
  load: { filter: { id: /^\0.*\.svelte$/ }, handler: () => "export default {}\n" },
}

async function buildEntry(framework: keyof typeof entries, files: Record<string, string>): Promise<string> {
  const root = await tempDir("vitehub-auth-client-build-")
  await writeAuthFile(root)
  await writeFiles(root, {
    ...files,
    "entry.ts": `import { authClient } from ${JSON.stringify(join(srcRoot, entries[framework].module))}\n${entries[framework].use}\n`,
  })
  const output = await build({
    root,
    configFile: false,
    logLevel: "silent",
    plugins: [stubSvelteComponents, hubAuth()],
    build: { write: false, minify: false, lib: { entry: join(root, "entry.ts"), formats: ["es"] } },
  }) as Rollup.RollupOutput | Rollup.RollupOutput[]
  return [output].flat().flatMap(result => result.output).map(chunk => chunk.type === "chunk" ? chunk.code : "").join("\n")
}

describe("the default Auth client of the React, Svelte, and Vue entries", () => {
  describe.each(Object.keys(entries) as Array<keyof typeof entries>)("%s", (framework) => {
    it.each(Object.entries(clientFiles))("builds with %s", async (name, files) => {
      const code = await buildEntry(framework, files)

      if (name !== "none") expect(code).toContain("/from-client-file")
      if (name.endsWith("auth.client.extend.ts")) expect(code).toContain("from-extension")
    }, 60_000)
  })
})
