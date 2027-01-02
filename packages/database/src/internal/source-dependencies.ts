import { statSync } from "node:fs"
import { isBuiltin } from "node:module"
import { dirname, extname, resolve } from "node:path"

import { getTsconfig } from "get-tsconfig"
import { isAbsolute } from "pathe"

export function readInheritedTsconfig(dir: string): ReturnType<typeof getTsconfig> {
  try {
    return getTsconfig(dir)
  }
  catch (error) {
    if (error instanceof Error && /^File '.+' not found\.$/.test(error.message)) return null
    throw error
  }
}

export function hostAliases(alias: Record<string, string> | undefined): [string, string][] {
  return Object.entries(alias ?? {}).filter(([, target]) => isAbsolute(target)).map(([name, target]) => [name.replace(/\/+$/, ""), target])
}

const extensions = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]

const isFile = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() === true

/** Resolve relative source imports the same way Vite and Nuxt resolve TypeScript files. */
export function resolveSourceImport(specifier: string, importer: string, require: NodeRequire) {
  if (isBuiltin(specifier)) return
  try { return require.resolve(specifier, { paths: [dirname(importer)] }) }
  catch { /* source-level fallback below */ }
  if (!specifier.startsWith(".") && !specifier.startsWith("/")) return
  const base = resolve(dirname(importer), specifier)
  const candidates = extname(base) ? [base] : extensions.map(extension => `${base}${extension}`)
  for (const candidate of candidates) if (isFile(candidate)) return candidate
  for (const extension of extensions.slice(1)) {
    const candidate = `${base}/index${extension}`
    if (isFile(candidate)) return candidate
  }
}
