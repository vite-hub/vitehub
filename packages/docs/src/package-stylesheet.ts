/* Find a package's stylesheet from its manifest. Check the package name and style export before using them. */
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import { invariantError } from "@vite-hub/internal/invariant"
import * as v from "valibot"

const packageNameSchema = v.object({
  name: v.optional(v.string()),
})

const packageStyleExportsSchema = v.object({
  exports: v.object({
    ".": v.object({
      style: v.string(),
    }),
  }),
})

function readPackageName(file: string): string | undefined {
  const raw: unknown = JSON.parse(readFileSync(file, "utf8"))
  const parsed = v.safeParse(packageNameSchema, raw)
  return parsed.success ? parsed.output.name : undefined
}

export function stylesheet(name: string): string {
  let root = dirname(fileURLToPath(import.meta.resolve(name)))
  while (!existsSync(join(root, "package.json")) || readPackageName(join(root, "package.json")) !== name) {
    if (dirname(root) === root) throw invariantError(`a resolved package has a package.json above its entry, but ${name} has none`)
    root = dirname(root)
  }
  const raw: unknown = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  const { exports } = v.parse(packageStyleExportsSchema, raw)
  return join(root, exports["."].style)
}
