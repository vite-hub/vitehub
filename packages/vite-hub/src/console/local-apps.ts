/*
 * Each console/<name>.vue or console/<name>/ directory owns one section. Grouped pages share
 * the section grant. Their viewer ids are route segments, never filesystem paths. The logo is
 * console/<name>/icon.svg, or console/<name>.svg next to a single page.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { viteHubErrorDiagnostics } from "../error-diagnostics.ts"
import { buildConsoleViewer } from "./component-build.ts"
import { isReservedConsoleSectionId } from "./plugin-sections.ts"
import { isConsoleSectionId } from "./runtime/sections.ts"

import type { ConsoleContributedSection, ConsoleViewerBundle } from "./runtime/definitions.ts"

function label(id: string) {
  return id.charAt(0).toUpperCase() + id.slice(1).replaceAll("-", " ")
}

function files(directory: string) {
  return readdirSync(directory, { withFileTypes: true })
    .filter(entry => !entry.name.startsWith("."))
    .sort((a, b) => a.name.localeCompare(b.name, "en"))
}

function invalid(file: string, reason: string) {
  return viteHubErrorDiagnostics.VITE_HUB_CONSOLE_APP_INVALID({ file, reason })
}

const maxLogoLength = 32_768

function logo(file: string) {
  if (!existsSync(file)) return "i-lucide-panels-top-left"
  const icon = `data:image/svg+xml,${encodeURIComponent(readFileSync(file, "utf8").trim())}`
  if (icon.length > maxLogoLength) throw invalid(file, "Use a logo smaller than 32 KB.")
  return icon
}

export async function buildConsoleApps(root: string, taken: readonly string[]) {
  const directory = join(root, "console")
  const sections: ConsoleContributedSection[] = []
  const viewers: ConsoleViewerBundle[] = []
  if (!existsSync(directory)) return { sections, viewers }
  for (const entry of files(directory)) {
    const grouped = entry.isDirectory()
    if (!grouped && !(entry.isFile() && entry.name.endsWith(".vue"))) continue
    const file = join(directory, entry.name)
    const pages = grouped ? files(file).filter(page => page.isFile() && page.name.endsWith(".vue")) : [entry]
    if (!pages.length) continue
    const id = grouped ? entry.name : entry.name.slice(0, -4)
    if (!isConsoleSectionId(id)) throw invalid(file, "Use a lowercase route segment for the app name.")
    if (isReservedConsoleSectionId(id) || taken.includes(id) || sections.some(section => section.id === id)) {
      throw invalid(file, `The section "${id}" is already in use.`)
    }
    const index = pages.find(page => page.name === "index.vue") ?? pages[0]
    const section: ConsoleContributedSection = {
      id, label: label(id), description: label(id), icon: logo(grouped ? join(file, "icon.svg") : join(directory, `${id}.svg`)), view: { kind: "console-app", notice: "" },
    }
    const links = []
    for (const page of pages) {
      const path = join(page.parentPath, page.name)
      const name = page.name.slice(0, -4)
      if (!isConsoleSectionId(name)) throw invalid(path, "Use a lowercase route segment for the page name.")
      if (grouped) links.push({
        id: name, label: name === "index" ? "Overview" : label(name), icon: "i-lucide-file-text",
        ...(page === index ? { index: true } : {}), view: { kind: "console-app" as const },
      })
      viewers.push(await buildConsoleViewer(root, id, name, path))
    }
    if (grouped) section.pages = links
    sections.push(section)
  }
  return { sections, viewers }
}
