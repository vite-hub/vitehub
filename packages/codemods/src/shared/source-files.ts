import { posix } from "node:path"

import { glob } from "tinyglobby"

import { getDetectCache } from "./detect.ts"

const ignoredPatterns = ["**/node_modules/**", "**/.nuxt/**", "**/.output/**", "**/dist/**", "**/.vitehub-migrate-*/**", "**/*.d.ts", "**/*.d.mts", "**/*.d.cts"]

async function scanSources(cwd: string): Promise<string[]> {
  const options = { cwd, ignore: ignoredPatterns, followSymbolicLinks: false }
  const [files, manifests] = await Promise.all([
    glob("**/*.{ts,mts,cts,js,mjs,cjs,tsx,jsx}", options),
    glob("**/package.json", options),
  ])
  const boundaries = new Set(manifests.map(file => posix.dirname(file)))
  return files.filter((file) => {
    for (let directory = posix.dirname(file); directory !== "."; directory = posix.dirname(directory)) {
      if (boundaries.has(directory)) return false
    }
    return true
  }).sort()
}

export async function listSources(cwd: string): Promise<string[]> {
  const cache = getDetectCache()
  if (!cache) return await scanSources(cwd)
  let pending = cache.sources.get(cwd)
  if (!pending) {
    pending = scanSources(cwd)
    cache.sources.set(cwd, pending)
  }
  return await pending
}
