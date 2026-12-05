import { readFile } from "node:fs/promises"
import { join, posix } from "node:path"
import { pathToFileURL } from "node:url"

import { end, parseProgram, start, walk } from "@vite-hub/internal/ast"
import { resolveModulePath } from "exsolve"
import MagicString from "magic-string"
import { glob } from "tinyglobby"

import { readDependencies } from "../shared/detect.ts"

import type { Codemod, CodemodContext, CodemodResult, FileEdit, FollowUp } from "../types.ts"

const ignoredPatterns = ["**/node_modules/**", "**/.nuxt/**", "**/.output/**", "**/dist/**", "**/.vitehub-migrate-*/**", "**/*.d.ts", "**/*.d.mts", "**/*.d.cts"]
const sources = new Set(["h3", "nitro/h3"])
const target = "vite-hub/server"

async function listSources(cwd: string): Promise<string[]> {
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

function rewrite(file: string, code: string): string | undefined {
  if (!/["']h3["']|["']nitro\/h3["']/.test(code)) return undefined
  const program = parseProgram(code, { jsx: file.endsWith("x"), typescript: /\.[cm]?tsx?$/.test(file) })
  const output = new MagicString(code)
  let changed = false
  walk(program, (node) => {
    if (node.type !== "ImportDeclaration" && node.type !== "ExportNamedDeclaration" && node.type !== "ExportAllDeclaration") return
    const source = node.source
    if (!source || !sources.has(source.value)) return
    const quote = code[start(source)]
    output.overwrite(start(source), end(source), `${quote}${target}${quote}`)
    changed = true
  })
  return changed ? output.toString() : undefined
}

async function plan(cwd: string): Promise<{ edits: FileEdit[], followUps: FollowUp[] }> {
  const edits: FileEdit[] = []
  const followUps: FollowUp[] = []
  for (const file of await listSources(cwd)) {
    const before = await readFile(join(cwd, file), "utf8")
    try {
      const after = rewrite(file, before)
      if (after !== undefined) edits.push({ path: file, before, after })
    }
    catch (error) {
      followUps.push({ file, message: `The codemod could not parse this file (${error instanceof Error ? error.message : String(error)}). Import H3 from "${target}" by hand.` })
    }
  }
  return { edits, followUps }
}

async function migrate({ cwd, dependencyRoot = cwd }: CodemodContext): Promise<CodemodResult> {
  const empty = { edits: [], followUps: [], notes: [], nextSteps: [] }
  if (!(await readDependencies(cwd)).has("vite-hub")) return { summary: "found no app that depends on vite-hub", ...empty }
  const { edits, followUps } = await plan(cwd)
  if ((edits.length || followUps.length) && !resolveModulePath(target, {
    from: pathToFileURL(join(dependencyRoot, "package.json")),
    try: true,
    cache: false,
  })) {
    return {
      ...empty,
      summary: `left H3 imports unchanged because ${target} does not resolve`,
      nextSteps: [`Upgrade vite-hub to a version that exports ${target}, install the app's dependencies, then rerun the codemod.`],
    }
  }
  return {
    summary: edits.length ? `moved the H3 imports of ${edits.length} file(s) to ${target}` : followUps.length ? "left files that need a manual check" : "found no import from h3 or nitro/h3",
    edits,
    followUps,
    notes: [],
    nextSteps: edits.length ? [`Remove \`h3\` from package.json when no other code needs it, then run your install command.`] : [],
  }
}

export const viteHubServer: Codemod = {
  name: "vite-hub-server",
  description: `Import the H3 server API from ${target} instead of h3 or nitro/h3`,
  usage: "[dir]",
  async detect({ cwd }) {
    if (!(await readDependencies(cwd)).has("vite-hub")) return undefined
    for (const file of await listSources(cwd)) {
      const code = await readFile(join(cwd, file), "utf8")
      try {
        if (rewrite(file, code) !== undefined) return { reason: `${file} imports from h3 or nitro/h3` }
      }
      catch {
        continue
      }
    }
    return undefined
  },
  run: migrate,
}
