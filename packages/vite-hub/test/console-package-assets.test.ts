import { existsSync, globSync, readFileSync, statSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { describe, expect, it } from "vitest"

describe("Console package assets", () => {
  it("ships the local Console with its scripts, styles, and fonts", () => {
    const root = fileURLToPath(new URL("../dist/console-local", import.meta.url))
    const html = readFileSync(resolve(root, "index.html"), "utf8")
    expect(html).toContain('name="vitehub-console-mode" content="local"')
    expect(html).toContain("data-vitehub-page-tools")
    const urls = Array.from(html.matchAll(/(?:src|href)="(?!data:)([^"]+)"/g), match => match[1]!)
    expect(urls.some(url => url.endsWith(".js"))).toBe(true)
    expect(urls.some(url => url.endsWith(".css"))).toBe(true)
    for (const url of urls) {
      expect(url).toMatch(/^\/_vitehub\/console\/assets\//)
      expect(existsSync(resolve(root, url.slice("/_vitehub/console/".length))), url).toBe(true)
    }
    expect(globSync("assets/*.woff2", { cwd: root }).length).toBeGreaterThan(0)
  })

  it("shares the chart and math renderers between Markdown and the Content editor", () => {
    const root = fileURLToPath(new URL("../dist/console-local", import.meta.url))
    expect(globSync("assets/chunks/temml-*.js", { cwd: root })).toHaveLength(1)
    const charts = globSync("assets/chunks/draw-*.js", { cwd: root })
    expect(charts.filter(file => readFileSync(resolve(root, file)).length > 100_000)).toHaveLength(1)
  })

  it("ships the selected Console grammars without the full Shiki language catalog", () => {
    const root = fileURLToPath(new URL("../dist/console-local", import.meta.url))
    expect(globSync("assets/chunks/typescript-*.js", { cwd: root })).not.toHaveLength(0)
    expect(globSync("assets/chunks/emacs-lisp-*.js", { cwd: root })).toEqual([])
  })

  it.each([
    ["console-app", ["agent-invocation", "console-agent-session", "console-session-inspector", "console-usage"]],
    ["console-agent-session", ["console-session-inspector", "console-page-changes"]],
  ] as const)("keeps heavy views out of the static imports of %s", (parent, views) => {
    const root = fileURLToPath(new URL("../dist/console-local/assets/chunks", import.meta.url))
    const chunks = globSync(`${parent}-????????.js`, { cwd: root })
    expect(chunks).toHaveLength(1)
    const code = readFileSync(resolve(root, chunks[0]!), "utf8")
    const imports = Array.from(code.matchAll(/(import\(|from|import)\s*["'`]\.\/([\w-]+)-[\w-]{8}\.js/g))
    for (const view of views) {
      const kinds = imports.filter(match => match[2] === view).map(match => match[1])
      expect(kinds, view).toEqual(["import("])
    }
  })

  it("ships no Console sources beside the built Console", () => {
    const dist = fileURLToPath(new URL("../dist", import.meta.url))
    expect(globSync("**/*.{vue,ts}", { cwd: dist }).filter(file => !file.endsWith(".d.ts"))).toEqual([])
  })

  it("keeps the local Console within its size budget with only the Pierre code themes", () => {
    const root = fileURLToPath(new URL("../dist/console-local", import.meta.url))
    const bytes = globSync("**/*", { cwd: root, withFileTypes: true })
      .filter(entry => entry.isFile())
      .reduce((total, entry) => total + statSync(resolve(entry.parentPath, entry.name)).size, 0)
    expect(bytes).toBeLessThan(14_200_000)
    expect(globSync("assets/chunks/pierre-dark-*.js", { cwd: root })).not.toHaveLength(0)
    expect(globSync("assets/chunks/andromeeda-*.js", { cwd: root })).toEqual([])
  })
})
