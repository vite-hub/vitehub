import { stat, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { normalizeNitroPreset } from "@vite-hub/internal/deployment"

const serverFile = "server.mjs"

const entry = [
  "import { enableCompileCache, flushCompileCache } from \"node:module\"",
  "import { fileURLToPath } from \"node:url\"",
  "enableCompileCache(fileURLToPath(new URL(\"./.compile-cache\", import.meta.url)))",
  `const server = await import("./${serverFile}")`,
  "flushCompileCache()",
  "export default server.default",
  "",
].join("\n")

/** `node-middleware` and `node-cluster` outputs have exports or workers that an entry would hide. */
export function isStandaloneNodePreset(preset: string | undefined): boolean {
  const name = preset === undefined ? undefined : normalizeNitroPreset(preset)
  return name === "node" || name === "node-server"
}

/**
 * Nitro writes its server as `server.mjs`, so chunks that import the entry chunk by name keep working. This writes a
 * small `index.mjs` next to it. The entry turns on the Node compile cache before it imports the server, because static
 * imports compile before the body of a module runs. The entry exports the default export of the server and no named
 * export. Returns false if Nitro did not emit `server.mjs` or already wrote an `index.mjs`.
 */
export async function writeCompileCacheEntry(serverDir: string): Promise<boolean> {
  const server = await stat(join(serverDir, serverFile)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined
    throw error
  })
  if (!server?.isFile()) return false
  return writeFile(join(serverDir, "index.mjs"), entry, { encoding: "utf8", flag: "wx" }).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "EEXIST") return false
      throw error
    },
  )
}

interface BundlerOutputConfig {
  output?: object | object[]
}

/**
 * Nitro reads `rollupConfig.output.entryFileNames` for the bundle and for the prerender server. A value in
 * `rolldownConfig` wins over it, so an output that the app sets there gets the name too.
 */
export function nameNitroServerEntry(options: { rolldownConfig?: BundlerOutputConfig, rollupConfig?: BundlerOutputConfig }): void {
  const name = (config: BundlerOutputConfig) => {
    config.output = Array.isArray(config.output)
      ? config.output.map(output => ({ ...output, entryFileNames: serverFile }))
      : { ...config.output, entryFileNames: serverFile }
  }
  name(options.rollupConfig ??= {})
  if (options.rolldownConfig?.output) name(options.rolldownConfig)
}
