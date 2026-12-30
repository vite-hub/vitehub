import { readFile, readdir } from "node:fs/promises"
import { relative, resolve } from "node:path"

import { describe, expect, it } from "vitest"

const contentRoot = resolve(import.meta.dirname, "../content/docs")
const frameworks = ["Nuxt", "Vite"]

const pagesAllowingNitroPlugin: Record<string, string> = {
  "codemods/nuxt-modules.md": "The codemod writes nitro() into the vite.config.ts of a Nitro app.",
  "agents/sandbox-tutorial.md": "The tutorial runs @vite-hub/sandbox alone with plain Nitro.",
  "frameworks/nitro.md": "The Nitro guide adds vitehub() to an app that already has nitro().",
}

const pagesAllowingH3Imports: Record<string, string> = {
  "agents/build-a-chat-app.md": "The pinned chat preview does not export vite-hub/server.",
  "agents/sandbox-tutorial.md": "The tutorial runs @vite-hub/sandbox alone with plain Nitro.",
  "channels/server-api.md": "The demo route installs @vite-hub/channels and h3 without vite-hub.",
  "codemods/nuxt-modules.md": "The diff shows an H3 import that the codemod does not change.",
  "frameworks/nitro.md": "The quick start uses Nitro's H3 helpers, which do not need the vite-hub/server export.",
  "frameworks/vite.md": "The quick start uses Nitro's H3 helpers, which do not need the vite-hub/server export.",
  "reference/doctor-rules.md": "The import rule shows the h3 import that it reports.",
}

const singleFramework: Record<string, string> = {
  "reference/config-file.md vitehub.config.ts": "The same standalone config file is loaded by Nuxt and Vite.",
  "analytics/index.md nuxt.config.ts": "A how-it-works step shows one option. The setup pages show both configs.",
  "env/index.md vite.config.ts": "A how-it-works step shows one option. The setup pages show both configs.",
  "logs/index.md vite.config.ts": "A how-it-works step shows one option. The setup pages show both configs.",
  "development/testing.md vite.config.ts": "Vitest reads a Vite plugin config, including when the app uses Nuxt.",
  "hosts/node-self-hosted.md vite.config.ts": "The systemd unit is checked for vitehub() in vite.config.ts builds only, not for the Nuxt module yet.",
  "blob/media.md nuxt.config.ts": "The Nuxt Image section is about @nuxt/image, which is a Nuxt module.",
  "docs-site/assistant.md nuxt.config.ts": "@vite-hub/docs is a Nuxt module.",
  "docs-site/configure.md nuxt.config.ts": "@vite-hub/docs is a Nuxt module.",
  "docs-site/get-started.md nuxt.config.ts": "@vite-hub/docs is a Nuxt module.",
  "docs-site/index.md nuxt.config.ts": "@vite-hub/docs is a Nuxt module.",
  "docs-site/nuxt-app.md nuxt.config.ts": "The tutorial adds the docs Nuxt module to an existing Nuxt app.",
  "docs-site/nuxt-app.md standalone/nuxt.config.ts": "The standalone docs module also requires Nuxt.",
  "frameworks/nuxt-server-auto-imports.md nuxt.config.ts": "The page is about the Nuxt module's server auto-imports.",
  "frameworks/nuxt.md nuxt.config.ts": "The page is about the Nuxt module.",
  "frameworks/vite.md vite.config.ts": "The page is about vitehub() in a Vite app.",
  "frameworks/nitro.md vite.config.ts": "The page is about vitehub() in an app that already has nitro().",
  "frameworks/tanstack-start.md vite.config.ts": "The page is about vitehub() in a TanStack Start app.",
  "frameworks/solidstart.md vite.config.ts": "The page is about vitehub() in a SolidStart app.",
  "frameworks/react-router.md vite.config.ts": "The page is about vitehub() in a React Router app.",
  "frameworks/analog.md vite.config.ts": "The page is about vitehub() in an Analog app.",
  "compare/nuxthub.md nuxt.config.ts": "The page migrates a NuxtHub app, which is a Nuxt app.",
  "codemods/nuxt-modules.md nuxt.config.ts": "The codemods migrate Nuxt modules, so they rewrite nuxt.config.ts only.",
  "codemods/index.md vite.config.ts": "The owner-plugins codemod rewrites the plugins array of vite.config.ts only.",
  "codemods/nuxt-modules.md vite.config.ts": "The Nitro 3 section shows the vite.config.ts that the codemod writes for a Nitro app.",
  "kv/server-api.md nuxt.config.ts": "nuxt-og-image and nuxt-security are Nuxt modules.",
  "agents/build-a-chat-app.md nuxt.config.ts": "The tutorial builds a Nuxt app with Nuxt UI.",
  "console/access.md nuxt.config.ts": "Nuxt route rules for @nuxtjs/robots have no Vite form.",
  "device/browser-api.md nuxt.config.ts": "The section is about the client plugin of the Nuxt module. A Vite app calls openDevice() itself.",
  "reference/doctor-rules.md nuxt.config.ts": "Each example shows the config that one Doctor rule reports.",
  "auth/protect-pages.md nuxt.config.ts": "The page guard reads the meta of Nuxt pages, so the page is about Nuxt apps only.",
  "reference/doctor-rules.md vite.config.ts": "Each example shows the config that one Doctor rule reports.",
  "web-container/vivari.md vite.config.ts": "vivariVitePlugin() is for a plain Vite app. Any other server serves prepareVivariAssets() itself, as the page shows next.",
  "ui/installation.md nuxt/nuxt.config.ts": "The page installs the Vue UI package in Nuxt and in Vite side by side.",
  "ui/installation.md nuxt/defaults/nuxt.config.ts": "The page installs the Vue UI package in Nuxt and in Vite side by side.",
  "ui/installation.md vite/vite.config.ts": "The page installs the Vue UI package in Nuxt and in Vite side by side.",
  "ui/chat-tutorial.md nuxt.config.ts": "The tutorial uses the UI Nuxt module. Installation shows Vue with Vite.",
  "ui/get-started.md nuxt.config.ts": "UI parts are Vue components, so the page shows Nuxt and Vue with Vite. Nitro has no pages.",
  "ui/get-started.md vite.config.ts": "UI parts are Vue components, so the page shows Nuxt and Vue with Vite. Nitro has no pages.",
  "agents/process-hosts.md vite.config.ts": "processAgentHost() and agentHostRoutes() set Nitro up from a Vite plugin, which Nuxt does not read.",
  "agents/sandbox-tutorial.md vite.config.ts": "The tutorial runs @vite-hub/sandbox alone with plain Nitro.",
  "comments/configure.md vite.config.ts": "These Database strings belong to comments() used alone.",
  "comments/get-started.md vite.config.ts": "The tutorial adds Comments alone, without a ViteHub app.",
  "comments/get-started.md node/vite.config.ts": "The tutorial adds Comments alone, without a ViteHub app.",
  "comments/index.md vite.config.ts": "Use without ViteHub shows comments() alone, without a ViteHub app.",
}

async function markdownFiles(directory: string): Promise<string[]> {
  const files: string[] = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name)
    if (entry.isDirectory() && entry.name !== "diagnostics") files.push(...await markdownFiles(path))
    else if (entry.name.endsWith(".md")) files.push(path)
  }
  return files
}

interface ConfigBlock { label: string, line: number, code: string, tab?: string, group?: number }
interface TabsGroup { id: number, line: number, labels: string[], optional?: boolean }

function configBlocks(source: string): { blocks: ConfigBlock[], groups: TabsGroup[], unlabeled: number[] } {
  const lines = source.replaceAll("\r\n", "\n").split("\n")
  const blocks: ConfigBlock[] = []
  const unlabeled: number[] = []
  const groups: TabsGroup[] = []
  const stack: { colons: number, name: string, group?: number, tab?: string }[] = []
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!
    const fence = /^\s*(`{3,})(\S*)[^[]*(?:\[([^\]]+)\])?/.exec(line)
    if (fence) {
      const close = fence[1]!
      const start = index
      while (++index < lines.length && lines[index]!.trim() !== close);
      const label = fence[3]
      const code = lines.slice(start + 1, index).join("\n")
      if (!label && /^(?:ts|js)$/.test(fence[2]!) && /\bvitehub\(\{|\bdefine(?:Nuxt)?Config\(/.test(code)) unlabeled.push(start + 1)
      if (label && /(?:^|\/)(?:vite|nuxt)\.config\.ts$/.test(label)) {
        const tab = stack.findLast(entry => entry.name === "tabs-item" || entry.name === "framework")?.tab
        const group = tab === undefined ? undefined : stack.findLast(entry => entry.group !== undefined)?.group
        blocks.push({ label, line: start + 1, code, tab, group })
      }
      continue
    }
    const open = /^\s*(:{2,})([a-z][\w-]*)(\{[^}]*\})?\s*$/.exec(line)
    if (open) {
      const entry: { colons: number, name: string, group?: number, tab?: string } = { colons: open[1]!.length, name: open[2]! }
      if (entry.name === "tabs" && /sync="framework"/.test(open[3] ?? "")) {
        entry.group = groups.length
        groups.push({ id: groups.length, line: index + 1, labels: [] })
      }
      if (entry.name === "code-tree") {
        entry.group = groups.length
        groups.push({ id: groups.length, line: index + 1, labels: [], optional: true })
      }
      if (entry.name === "tabs-item" || entry.name === "framework") {
        entry.tab = /(?:label|name)="([^"]*)"/.exec(open[3] ?? "")?.[1]
        const group = stack.findLast(item => item.group !== undefined)?.group
        if (group !== undefined && entry.tab) groups[group]!.labels.push(entry.tab)
      }
      stack.push(entry)
      continue
    }
    const close = /^\s*(:{2,})\s*$/.exec(line)
    if (close) {
      const at = stack.findLastIndex(entry => entry.colons === close[1]!.length)
      if (at >= 0) stack.length = at
    }
  }
  return { blocks, groups, unlabeled }
}

function dedent(code: string): string {
  const lines = code.split("\n")
  const indent = Math.min(...lines.filter(line => line.trim()).map(line => line.length - line.trimStart().length))
  return lines.map(line => line.slice(Math.min(indent, line.length - line.trimStart().length))).join("\n")
}

function closing(code: string, open: number): number {
  let depth = 0
  for (let at = open; at < code.length; at++) {
    const char = code[at]!
    if (char === "'" || char === "\"" || char === "`") at = code.indexOf(char, at + 1)
    else if (char === "/" && code[at + 1] === "/") at = code.indexOf("\n", at)
    else if ("{[(".includes(char)) depth++
    else if ("}])".includes(char) && --depth === 0) return at + 1
    if (at < 0) break
  }
  return code.length
}

function entries(code: string, open: number): Map<string, string> {
  const body = code.slice(open + 1, closing(code, open) - 1).replace(/\/\/[^\n]*/g, "")
  const out = new Map<string, string>()
  let depth = 0
  let from = 0
  const add = (part: string) => {
    const match = /^\s*([\w$]+)\s*:\s*([\s\S]*?)\s*$/.exec(part)
    if (match) out.set(match[1]!, match[2]!.replace(/\s+/g, " ").replace(/,\s*([}\]])/g, " $1").replaceAll("\"", "'"))
  }
  for (let at = 0; at < body.length; at++) {
    const char = body[at]!
    if (char === "'" || char === "\"" || char === "`") {
      at = body.indexOf(char, at + 1)
      if (at < 0) break
    }
    else if ("{[(".includes(char)) depth++
    else if ("}])".includes(char)) depth--
    else if (char === "," && depth === 0) { add(body.slice(from, at)); from = at + 1 }
  }
  add(body.slice(from))
  return out
}

function flattenOptions(options: Map<string, string>, prefix = ""): Map<string, string> {
  const out = new Map<string, string>()
  for (const [key, value] of options) {
    const path = `${prefix}${key}`
    const nested = value.startsWith("{") ? entries(value, 0) : undefined
    if (nested?.size) {
      for (const [key, value] of flattenOptions(nested, `${path}.`)) out.set(key, value)
    }
    else out.set(path, value)
  }
  return out
}

function vitehubOptions(source: string, mode: "development" | "production"): string | undefined {
  const code = dedent(source).replace(/command\s*===\s*(['"])serve\1\s*\?\s*(false|true|'[^']*'|"[^"]*"|\{[^{}]*\})\s*:\s*(false|true|'[^']*'|"[^"]*"|\{[^{}]*\})/g, mode === "development" ? "$2" : "$3")
  let options: Map<string, string>
  let overrides = new Map<string, string>()
  let env = new Map<string, string>()
  const nuxt = code.indexOf("defineNuxtConfig(")
  if (nuxt >= 0) {
    const key = /^ {2}vitehub:\s*/m.exec(code.slice(nuxt))
    if (!key) return code.includes("vite-hub/nuxt") ? "" : undefined
    options = entries(code, nuxt + key.index + key[0].length)
    const modeKey = new RegExp(`^ {2}\\$${mode}:\\s*`, "m").exec(code.slice(nuxt))
    if (modeKey) {
      const config = entries(code, nuxt + modeKey.index + modeKey[0].length).get("vitehub")
      if (config?.startsWith("{")) overrides = entries(config, 0)
    }
  }
  else {
    const call = /vitehub\(/.exec(code)
    if (!call) return undefined
    const open = call.index + call[0].length
    options = code[open] === ")" ? new Map() : entries(code, open)
    const config = /defineConfig\(\{/.exec(code)
    const topEnv = config ? /^ {2}env:\s*/m.exec(code.slice(config.index)) : null
    if (config && topEnv) {
      const at = config.index + topEnv.index + topEnv[0].length
      if (code[at] === "{") env = entries(code, at)
      else options.set("env", code.slice(at, closing(code, code.indexOf("(", at))).replace(/\s+/g, " "))
    }
  }
  const optionEnv = options.get("env")
  if (optionEnv !== undefined && !optionEnv.startsWith("{")) options.set("env", optionEnv.replace(/\s+/g, " "))
  if (optionEnv?.startsWith("{")) {
    options.delete("env")
    for (const [key, value] of entries(optionEnv, 0)) env.set(key, value)
  }
  for (const [key, value] of env) options.set(`env.${key}`, value)
  options = flattenOptions(options)
  for (const [key, value] of flattenOptions(overrides)) {
    for (const path of options.keys()) if (key.startsWith(`${path}.`) || path.startsWith(`${key}.`)) options.delete(path)
    options.set(key, value)
  }
  return [...options].map(([key, value]) => `${key}=${value}`).sort().join("\n")
}

describe("framework tabs", async () => {
  const pages = await Promise.all((await markdownFiles(contentRoot)).map(async path => ({
    page: relative(contentRoot, path),
    ...configBlocks(await readFile(path, "utf8")),
  })))

  it("shows every app config for Nuxt and Vite", () => {
    const missing = pages.flatMap(({ page, blocks }) => blocks
      .filter(block => block.group === undefined && !singleFramework[`${page} ${block.label}`])
      .map(block => `${page}:${block.line} ${block.label}`))
    expect(missing).toEqual([])
  })

  it("has no Nitro framework tab", () => {
    const tabs = pages.flatMap(({ page, groups }) => groups.filter(group => group.labels.some(label => /^Nitro\b/.test(label))).map(group => `${page}:${group.line}`))
    expect(tabs).toEqual([])
  })

  it("imports nitro/vite only on the allowlisted pages", async () => {
    const found = (await Promise.all((await markdownFiles(contentRoot)).map(async path => (await readFile(path, "utf8")).includes("nitro/vite") ? relative(contentRoot, path) : undefined))).filter(Boolean)
    expect(found.sort()).toEqual(Object.keys(pagesAllowingNitroPlugin).sort())
  })

  it("imports H3 helpers from vite-hub/server except on the allowlisted pages", async () => {
    const found = (await Promise.all((await markdownFiles(contentRoot)).map(async path => /from\s+['"](?:nitro\/h3|h3)['"]/.test(await readFile(path, "utf8")) ? relative(contentRoot, path) : undefined))).filter(Boolean)
    expect(found.sort()).toEqual(Object.keys(pagesAllowingH3Imports).sort())
  })

  it("names the config file of every config snippet", () => {
    const missing = pages.flatMap(({ page, unlabeled }) => unlabeled.map(line => `${page}:${line}`))
    expect(missing).toEqual([])
  })

  it("orders the tabs Nuxt, Vite", () => {
    const wrong = pages.flatMap(({ page, groups }) => groups
      .filter(group => !(group.optional && group.labels.length === 0) && group.labels.join() !== frameworks.join())
      .map(group => `${page}:${group.line} ${group.labels.join(", ")}`))
    expect(wrong).toEqual([])
  })

  it.each(["development", "production"] as const)("passes the same ViteHub options in every tab in %s", (mode) => {
    const drift = pages.flatMap(({ page, blocks }) => {
      const byGroup = Map.groupBy(blocks.filter(block => block.group !== undefined), block => block.group!)
      return [...byGroup.values()].flatMap((group) => {
        const options = new Set(group.map(block => vitehubOptions(block.code, mode)).filter(option => option !== undefined))
        return options.size > 1 ? [`${page}:${group[0]!.line} ${[...options].join(" | ")}`] : []
      })
    })
    expect(drift).toEqual([])
  })
})
