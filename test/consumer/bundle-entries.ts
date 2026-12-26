import { readFileSync } from "node:fs"
import { findPackageJSON } from "node:module"
import { isAbsolute } from "node:path"
import { pathToFileURL } from "node:url"

import { build } from "vite"

function packageMapsImport(id: string, importer: string) {
  const manifest = findPackageJSON(pathToFileURL(importer))
  if (!manifest) return false
  const { imports }: { imports?: Record<string, unknown> } = JSON.parse(readFileSync(manifest, "utf8"))
  return imports !== undefined && id in imports
}

export async function bundleEntries(root: string, entries: readonly string[]) {
  if (entries.length === 0) return
  await build({
    build: { rollupOptions: { input: [...entries] }, ssr: true, write: false },
    configFile: false,
    logLevel: "silent",
    plugins: [{
      enforce: "pre",
      name: "vitehub-code-only",
      async resolveId(id, importer, options) {
        if (/^(?:virtual|cloudflare):/.test(id)) return { external: true, id }
        if (!importer || !isAbsolute(importer)) return
        if (id.startsWith("#")) return packageMapsImport(id, importer) ? undefined : { external: true, id }
        if (/^(?:[./]|@vite-hub\/|vite-hub(?:\/|$))/.test(id)) return
        const resolved = await this.resolve(id, importer, { ...options, skipSelf: true })
        return resolved?.id.startsWith("__vite-optional-peer-dep:") ? resolved : { external: true, id }
      },
    }],
    root,
    ssr: { noExternal: [/^@vite-hub\//, "vite-hub"] },
  })
}
