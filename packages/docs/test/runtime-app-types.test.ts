import { spawnSync } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { expect, it } from "vitest"

const docsTheme = resolve(import.meta.dirname, "../runtime/app/utils/docs-theme.ts")
const typescript7 = resolve(import.meta.dirname, "../../../node_modules/typescript-native/bin/tsc")

async function typecheck(paths: Record<string, string[]> = {}): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "docs-runtime-types-"))
  try {
    await writeFile(join(root, "tsconfig.json"), JSON.stringify({
      compilerOptions: {
        allowImportingTsExtensions: true,
        esModuleInterop: true,
        module: "preserve",
        moduleResolution: "bundler",
        noEmit: true,
        paths,
        skipLibCheck: true,
        strict: true,
        target: "esnext",
        types: [],
        verbatimModuleSyntax: true,
      },
      files: [docsTheme],
    }))
    const result = spawnSync(process.execPath, [typescript7, "-p", root], { encoding: "utf8" })
    return `${result.stdout}${result.stderr}`.trim()
  }
  finally {
    await rm(root, { force: true, recursive: true })
  }
}

it("typechecks the docs theme in a Nuxt app, where `typescript.hoist` maps defu to its package folder", async () => {
  await expect(typecheck({ defu: [resolve(import.meta.dirname, "../node_modules/defu")] })).resolves.toBe("")
})

it("typechecks the docs theme with the package exports of defu", async () => {
  await expect(typecheck()).resolves.toBe("")
})
