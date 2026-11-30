import { readFileSync } from "node:fs"

import { describe, expect, it } from "vitest"

import { resolveConsoleSectionIds } from "../src/console/runtime/sections"

describe("shared Console navigation layout", () => {
  it("enables every registered Database route through navigation", () => {
    const routes = readFileSync(new URL("../src/console/runtime/client/main.js", import.meta.url), "utf8")
    const enabled = resolveConsoleSectionIds({ database: true })
    const databaseSections = [...routes.matchAll(/consoleSection: "(databases?)"/g)].map(match => match[1])
    expect(databaseSections).toHaveLength(2)
    for (const section of databaseSections) expect(enabled).toContain(section)
  })

  it("loads file and diff renderers only when their views open", () => {
    const inspector = readFileSync(new URL("../src/console/runtime/components/console-session-inspector.vue", import.meta.url), "utf8")
    expect(inspector).toContain('defineAsyncComponent(() => import("./console-lazy-views").then(module => module.FileTree))')
    expect(inspector).toContain('defineAsyncComponent(() => import("./console-lazy-views").then(module => module.PatchDiff))')
    expect(inspector).not.toMatch(/import \{[^}]*\b(?:FileTree|PatchDiff)\b[^}]*\} from "@vite-hub\/ui"/)
    const invocation = readFileSync(new URL("../src/console/runtime/components/invocation/agent-invocation.ts", import.meta.url), "utf8")
    expect(invocation).toContain('defineAsyncComponent(() => import("../console-lazy-views.ts").then(module => module.PatchDiff))')
    expect(invocation).not.toMatch(/import \{[^}]*\bPatchDiff\b[^}]*\} from "@vite-hub\/ui"/)
  })

  it("moves page header tabs to their own row on a phone and keeps compact action labels for screen readers", () => {
    const header = readFileSync(new URL("../src/console/runtime/components/console-page-header.vue", import.meta.url), "utf8")
    expect(header).toMatch(/\.vitehub-page-header__tabs > \[data-slot="tabs"\] \{\s*width: max-content;/)
    const phone = [...header.matchAll(/@media \(width < 40rem\) \{([\s\S]*?)\n\}/g)].map((match) => match[1]).join("\n")
    expect(phone).toMatch(/\.vitehub-page-header__tabs \{[^}]*flex-basis: 100%;[^}]*order: 1;/)
    expect(phone).toContain('.vitehub-page-header__tabs [data-slot="tabs-tab"] [data-slot="leadingIcon"] {\n    display: none;')
    const compactLabel = phone.match(/\[data-compact\] > \[data-slot="label"\] \{([^}]*)\}/)?.[1] ?? ""
    expect(compactLabel).toContain("clip-path: inset(50%);")
    expect(compactLabel).not.toMatch(/display:\s*none|visibility:\s*hidden/)
    expect(phone).toContain('[data-compact]:has(> :is([data-slot="leadingIcon"], [data-slot="spinner"]))')
  })

  it("loads only the requested syntax grammar for workspace previews", () => {
    const preview = readFileSync(new URL("../src/console/runtime/components/console-session-code-preview.vue", import.meta.url), "utf8")
    const languages = readFileSync(new URL("../src/console/runtime/client/highlight-languages.ts", import.meta.url), "utf8")
    expect(preview).toContain('import("shiki/core")')
    expect(preview).toContain('import { consoleHighlightLanguages } from "../client/highlight-languages"')
    expect(preview).toContain("consoleHighlightLanguages[languageName]")
    expect(languages).toContain('typescript: () => import("shiki/langs/typescript.mjs")')
    expect(preview).not.toContain('import("shiki/bundle/web")')
    expect(languages).not.toContain('import("shiki/bundle/web")')
  })

  it("preserves fixed Console layouts when touch targets grow", () => {
    const header = readFileSync(new URL("../src/console/runtime/components/console-page-header.vue", import.meta.url), "utf8")
    const logs = readFileSync(new URL("../src/console/runtime/components/console-logs.vue", import.meta.url), "utf8")
    const database = readFileSync(new URL("../src/console/runtime/components/console-database.vue", import.meta.url), "utf8")
    expect(header).toMatch(/@media \(width < 40rem\) and \(pointer: coarse\) \{\s*\.vitehub-page-header__tabs \{\s*height: 3rem;/)
    expect(logs).toMatch(/<button\s+v-for="\{ data: entry \} in visibleEntries"[^>]*\bdata-touch-exact\b/)
    expect(database).toMatch(/<button\s+class="flex h-10 [^"]*"[^>]*:data-touch-exact="schemaDiagram \|\| undefined"/)
  })

  it("keeps navigation and phone pairing available without a sidebar or fine pointer", () => {
    const dashboard = readFileSync(new URL("../src/console/runtime/components/console-document-dashboard.vue", import.meta.url), "utf8")
    const site = readFileSync(new URL("../src/console/runtime/components/console-site.vue", import.meta.url), "utf8")
    expect(dashboard).toMatch(/<ConsolePageHeader\b[^>]*:toggle="!setup\?\.sourceHeadsOnly"/)
    const linkPhone = site.match(/<Button\b[^>]*@click="linkPhone"[^>]*>[\s\S]*?<\/Button>/)?.[0]
    expect(linkPhone).toContain("data-compact")
    expect(linkPhone).toContain('<span data-slot="label">Link phone</span>')
    expect(linkPhone).not.toMatch(/hidden/)
  })
})
