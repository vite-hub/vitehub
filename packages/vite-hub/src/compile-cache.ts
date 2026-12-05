import { rename, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { normalizeNitroPreset } from "@vite-hub/internal/deployment"

const serverFile = "server.mjs"

const entry = [
  "import { enableCompileCache } from \"node:module\"",
  "import { fileURLToPath } from \"node:url\"",
  "enableCompileCache(fileURLToPath(new URL(\"./.compile-cache\", import.meta.url)))",
  `const server = await import("./${serverFile}")`,
  "export default server.default",
  "",
].join("\n")

/** `node-middleware` and `node-cluster` outputs have exports or workers that an entry would hide. */
export function isStandaloneNodePreset(preset: string | undefined): boolean {
  const name = preset === undefined ? undefined : normalizeNitroPreset(preset)
  return name === "node" || name === "node-server"
}

/**
 * Moves the Nitro server to `server.mjs` and writes a small `index.mjs` in its place. The entry turns on the Node
 * compile cache before it imports the server, because static imports compile before the body of a module runs. The
 * entry exports the default export of the server and no named export.
 */
export async function writeCompileCacheEntry(serverDir: string): Promise<void> {
  await rename(join(serverDir, "index.mjs"), join(serverDir, serverFile))
  await writeFile(join(serverDir, "index.mjs"), entry, "utf8")
}
