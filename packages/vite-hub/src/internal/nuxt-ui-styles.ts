/**
 * Loads the kit style family in a Nuxt app that installed `@vite-hub/kit`, and the ViteHub UI core styles when it also
 * has `@vite-hub/ui`, so the app does not import them by hand. Next to the `@nuxt/ui` module it loads the scoped
 * family. The tokens go in the `theme` layer, so the app's own tokens and a stylesheet that still imports the same files
 * win. An app without the kit gets nothing.
 */
import { writeFileIfChangedSync } from "@vite-hub/internal/definition-catalog"
import { createRequire } from "node:module"
import { join } from "node:path"

import { isPackageInstalledInApp } from "./optional-owners.ts"

interface NuxtStylesTarget {
  options: {
    _installedModules?: Array<{ meta: { name?: string } }>
    buildDir: string
    css?: string[]
    rootDir?: string
  }
}

export function addViteHubUIStyles(nuxt: NuxtStylesTarget, hasUI: boolean): void {
  const rootDir = nuxt.options.rootDir || process.cwd()
  if (!isPackageInstalledInApp(rootDir, "@vite-hub/kit")) return
  const app = createRequire(join(rootDir, "package.json"))
  const family = nuxt.options._installedModules?.some(({ meta }) => meta.name === "@nuxt/ui") ? "default.scoped.css" : "default.css"
  const file = join(nuxt.options.buildDir, "vitehub/ui.css")
  writeFileIfChangedSync(file, [
    "@layer theme, base, kit, comark, components, utilities;",
    `@import ${JSON.stringify(app.resolve("@vite-hub/kit/styles/tokens.css"))} layer(theme);`,
    `@import ${JSON.stringify(app.resolve(`@vite-hub/kit/styles/${family}`))} layer(kit);`,
    ...(hasUI ? [`@import ${JSON.stringify(createRequire(import.meta.url).resolve("@vite-hub/ui/styles/core.css"))};`] : []),
    "",
  ].join("\n"))
  const css = (nuxt.options.css ??= [])
  if (!css.includes(file)) css.unshift(file)
}
