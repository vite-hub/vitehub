import { readFile } from "node:fs/promises"
import { isAbsolute, join, posix, relative, sep } from "node:path"

import { line, parseProgram, walk } from "@vite-hub/internal/ast"
import { glob } from "tinyglobby"

import { packageLayerSources, resolvePackageLayer } from "../shared/layers.ts"
import { moduleSource } from "../shared/module-source.ts"
import { layerSchemaFollowUps } from "./database.ts"
import { scriptBlocks } from "./sources.ts"

import type { NuxtConfigFile } from "../shared/nuxt-config.ts"
import type { FollowUp } from "../types.ts"
import type { Dialect } from "./config.ts"

const nuxtHubImport = /^(?:hub:|@nuxthub\/)/

function childDirectory(path: string) {
  return path !== "" && !isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`)
}

/** Inspects report-only package layers relative to the original app, not its scratch copy. */
export async function inspectPackageLayers(root: string, config: NuxtConfigFile, database: { dialect: Dialect, casing?: string } | undefined) {
  const followUps: FollowUp[] = []
  const directories = new Set<string>()
  for (const { source, node } of packageLayerSources(config)) {
    const directory = await resolvePackageLayer(root, source)
    if (!directory) {
      followUps.push({ file: config.fileName, line: line(node), message: `The codemod could not find the layer ${source} on disk, so it did not check it. Check the package entry and install the dependencies, or check the layer by hand for a schema in server/db/ and for NuxtHub imports.` })
      continue
    }
    const path = relative(root, directory)
    if (!path) continue
    const layer = path.split(sep).join("/")
    if (childDirectory(path)) directories.add(layer)
    const app = relative(directory, root)
    const appPrefix = childDirectory(app) ? `${app.split(sep).join("/")}/` : undefined
    const schemas = await layerSchemaFollowUps(directory, layer, source, database?.dialect, database?.casing)
    followUps.push(...schemas)
    if (database && !database.casing && schemas[0]) {
      followUps.push({ file: schemas[0].file, message: `Check whether the layer ${source} inherits a hub.db.casing setting before you move its schema.` })
    }
    const files = await glob(["**/*.{ts,mts,cts,js,mjs,cjs,tsx,jsx,vue}"], { cwd: directory, ignore: ["**/node_modules/**", "**/.nuxt/**", "**/.output/**", "**/dist/**"] })
    for (const file of files.sort()) {
      if (appPrefix && file.startsWith(appPrefix)) continue
      const code = await readFile(join(directory, file), "utf8")
      if (!/hub:|@nuxthub\//.test(code)) continue
      const location = posix.join(layer, file)
      let blocks: ReturnType<typeof scriptBlocks>
      try {
        blocks = scriptBlocks(file, code)
      }
      catch {
        blocks = []
      }
      for (const block of blocks) {
        let program
        try {
          program = parseProgram(block.code, { typescript: block.typescript, jsx: block.jsx })
        }
        catch {
          if (/hub:|@nuxthub\//.test(block.code)) followUps.push({ file: location, message: `The codemod could not parse this file in the layer ${source}. Check it for NuxtHub imports by hand.` })
          continue
        }
        walk(program, (item) => {
          const literal = moduleSource(item)
          if (!literal || !nuxtHubImport.test(literal.value)) return
          followUps.push({ file: location, line: line(literal) + block.lineOffset, message: `The layer ${source} uses "${literal.value}" here. The codemod does not edit package layers. Replace the NuxtHub imports of this layer by hand.` })
        })
      }
    }
  }
  return { directories: [...directories], followUps }
}
