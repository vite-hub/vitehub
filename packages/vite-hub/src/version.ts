import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import * as v from "valibot"

const packageVersionSchema = v.object({
  version: v.string(),
})

let installed: string | undefined

/**
 * The version of the installed `vite-hub` package, read from its `package.json`. The pkg.pr.new workflow sets a preview
 * version after the build, so a version that the build put in the code would name the npm release instead.
 */
export function readViteHubVersion(): string {
  if (installed === undefined) {
    const raw: unknown = JSON.parse(readFileSync(fileURLToPath(import.meta.resolve("vite-hub/package.json")), "utf8"))
    installed = v.parse(packageVersionSchema, raw).version
  }
  return installed
}
