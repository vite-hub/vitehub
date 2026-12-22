import { existsSync, globSync, readFileSync, statSync } from "node:fs"
import { dirname, resolve } from "node:path"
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

  it("ships the relative imports used by copied Vue components and TypeScript helpers", () => {
    const runtime = fileURLToPath(new URL("../dist/console/runtime", import.meta.url))
    const files = globSync("**/*.{vue,ts}", { cwd: runtime })
      .filter(file => !file.endsWith(".d.ts"))
    expect(files.length).toBeGreaterThan(0)
    const missing: string[] = []
    for (const file of files) {
      const path = resolve(runtime, file)
      const source = readFileSync(path, "utf8")
      const imports = source.matchAll(/(?:from\s*|import\s*(?:\(\s*)?)["'](\.[^"']+)["']/g)
      for (const [, specifier] of imports) {
        const target = resolve(dirname(path), specifier!)
        if (!["", ".ts", ".js", ".vue", ".json"].some(extension => existsSync(`${target}${extension}`))) {
          missing.push(`${file} imports ${specifier}`)
        }
      }
    }
    expect(missing).toEqual([])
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
