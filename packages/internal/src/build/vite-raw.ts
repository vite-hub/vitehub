/** esbuild and Rolldown use the same Vite raw query and file lookup order. */
import { stat } from "node:fs/promises"
import { resolve } from "node:path"

import { fileErrorCode } from "../source-files.ts"

export function parseViteRawRequest(id: string): { path: string } | undefined {
  const queryIndex = id.indexOf("?")
  if (queryIndex === -1 || !/(?:^|&)raw(?:&|$)/.test(id.slice(queryIndex + 1))) return
  return { path: id.slice(0, queryIndex) }
}

export async function resolveViteRawSpecifier(path: string, rootDir: string | undefined): Promise<string> {
  if (path.startsWith("/@fs/")) return path.slice("/@fs/".length)
  if (!rootDir || !path.startsWith("/")) return path

  const rootRelativePath = path.slice(1)
  const publicPath = resolve(rootDir, "public", rootRelativePath)
  try {
    await stat(publicPath)
    return publicPath
  }
  catch (error) {
    if (fileErrorCode(error) !== "ENOENT") throw error
    const rootPath = resolve(rootDir, rootRelativePath)
    const exists = async (file: string) => await stat(file).then(() => true, () => false)
    return await exists(rootPath) || !await exists(path) ? rootPath : path
  }
}
