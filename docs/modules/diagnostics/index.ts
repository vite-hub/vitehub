import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"

import { defineNuxtModule, useLogger } from "nuxt/kit"
import { parse as parseYaml } from "yaml"

import { readDiagnosticCodes } from "./catalog.ts"
import { diagnosticDirectory, diagnosticPages, diagnosticsFolder } from "./pages.ts"

import type { DiagnosticGuide } from "./pages.ts"

export default defineNuxtModule({
  meta: { name: "vitehub-diagnostics" },
  setup(_options, nuxt) {
    const logger = useLogger("vitehub-diagnostics")
    const docsRoot = nuxt.options.rootDir
    const started = performance.now()
    const written = writeDiagnosticPages({ root: resolve(docsRoot, ".."), content: join(docsRoot, "content"), guides: join(docsRoot, "diagnostics") })
    logger.info(`${written.pages} diagnostic pages (${written.changed} changed) in ${Math.round(performance.now() - started)} ms`)
  },
})

export interface WriteDiagnosticPagesOptions {
  root: string
  content: string
  guides: string
}

export function writeDiagnosticPages(options: WriteDiagnosticPagesOptions): { pages: number, changed: number } {
  const docs = join(options.content, "docs")
  const sections = readdirSync(docs, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name)
  const sectionTitles: Record<string, string> = {}
  const limits: Record<string, string> = {}
  for (const section of sections) {
    const navigation = join(docs, section, ".navigation.yml")
    const parsed: unknown = existsSync(navigation) ? parseYaml(readFileSync(navigation, "utf8")) : null
    const title = parsed && typeof parsed === "object" && "title" in parsed && typeof parsed.title === "string" ? parsed.title : null
    if (title) sectionTitles[section] = title
    const limitsFile = join(docs, section, "limits-and-errors.md")
    if (existsSync(limitsFile)) limits[section] = readFileSync(limitsFile, "utf8")
  }
  const pages = diagnosticPages({
    codes: readDiagnosticCodes(options.root),
    sectionTitles,
    limits,
    guides: readGuides(options.guides),
    repository: "https://github.com/vite-hub/vitehub",
  })

  let changed = 0
  for (const [file, source] of pages) {
    const target = join(options.content, file)
    if (existsSync(target) && readFileSync(target, "utf8") === source) continue
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, source)
    changed++
  }
  for (const directory of [...sections.map(section => `docs/${section}/${diagnosticsFolder}`), diagnosticDirectory("runtime")]) {
    const folder = join(options.content, directory)
    if (!existsSync(folder)) continue
    for (const entry of readdirSync(folder)) {
      if (pages.has(`${directory}/${entry}`)) continue
      rmSync(join(folder, entry), { force: true, recursive: true })
      changed++
    }
  }
  return { pages: pages.size, changed }
}

function readGuides(dir: string): Record<string, DiagnosticGuide> {
  if (!existsSync(dir)) return {}
  const guides: Record<string, DiagnosticGuide> = {}
  for (const entry of readdirSync(dir)) {
    const code = /^([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\.md$/.exec(entry)?.[1]
    if (!code) continue
    const source = readFileSync(join(dir, entry), "utf8")
    const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(source)
    guides[code] = match ? { frontmatter: match[1]!, body: match[2]! } : { frontmatter: "", body: source }
  }
  return guides
}
