import { readFile } from "node:fs/promises"
import { join, posix, relative, sep } from "node:path"

import { line } from "@vite-hub/internal/ast"
import { glob } from "tinyglobby"

import { packageLayerSources, resolvePackageLayer } from "../shared/layers.ts"
import { layerSchemaFollowUps } from "./database.ts"

import type { NuxtConfigFile } from "../shared/nuxt-config.ts"
import type { FollowUp } from "../types.ts"
import type { Dialect } from "./config.ts"

const nuxtHubImport = /["'`]((?:hub:|@nuxthub\/)[\w:/-]+)["'`]/

/**
 * Follow-ups for the layers that `extends` names by package. NuxtHub merged the schema of such a layer into the app
 * Database, and its server code imports NuxtHub. The layer is outside the app, so the codemod edits nothing in it.
 * `root` is the app directory, not a scratch copy of it.
 */
export async function findPackageLayerFollowUps(root: string, config: NuxtConfigFile, database: { dialect: Dialect, casing?: string } | undefined): Promise<FollowUp[]> {
  const followUps: FollowUp[] = []
  for (const { source, node } of packageLayerSources(config)) {
    const directory = await resolvePackageLayer(root, source)
    if (!directory) {
      followUps.push({ file: config.fileName, line: line(node), message: `The codemod could not find the layer ${source} on disk, so it did not check it. Install the dependencies and run the codemod again, or check the layer by hand for a schema in server/db/ and for NuxtHub imports.` })
      continue
    }
    const layer = relative(root, directory).split(sep).join("/") || "."
    if (database) followUps.push(...await layerSchemaFollowUps(directory, layer, source, database.dialect, database.casing))
    const files = await glob(["**/*.{ts,mts,cts,js,mjs,cjs,tsx,jsx,vue}"], { cwd: directory, ignore: ["**/node_modules/**", "**/.nuxt/**", "**/.output/**", "**/dist/**"] })
    for (const file of files.sort()) {
      const lines = (await readFile(join(directory, file), "utf8")).split("\n")
      for (const [index, text] of lines.entries()) {
        const name = nuxtHubImport.exec(text)?.[1]
        if (name) followUps.push({ file: posix.join(layer, file), line: index + 1, message: `The layer ${source} uses "${name}" here. The codemod does not edit a layer outside the app. Replace the NuxtHub imports of this layer by hand, the way the codemod replaced them in the app.` })
      }
    }
  }
  return followUps
}
