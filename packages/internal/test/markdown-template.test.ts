import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { build } from "esbuild"
import { afterEach, describe, expect, it } from "vitest"

import type { Plugin as EsbuildPlugin } from "esbuild"
import type { Rolldown } from "vite"

import { bundleEsbuildEntry } from "../src/build/esbuild.ts"
import { markdownTemplateRuntimeSpecifier, parseMarkdownTemplateRequest, renderMarkdownTemplateModule } from "../src/build/markdown-template.ts"
import { bundleEsmEntry } from "../src/build/rolldown.ts"

const tempDirs: string[] = []

async function createTempDir() {
  const dir = await mkdtemp(join(tmpdir(), "vitehub-internal-markdown-template-"))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { force: true, recursive: true })))
})

describe("parseMarkdownTemplateRequest", () => {
  it.each([
    ["./prompt.template.md", "./prompt.template.md"],
    ["/app/prompt.template.md", "/app/prompt.template.md"],
    ["./prompt.md?markdown-template", "./prompt.md"],
    ["./prompt.template.md?markdown-template", "./prompt.template.md"],
  ])("accepts %s", (id, path) => {
    expect(parseMarkdownTemplateRequest(id)).toEqual({ path })
  })

  it.each([
    "./prompt.md",
    "./prompt.template.md?raw",
    "./prompt.template.md#fragment",
    "./prompt.md?markdown-template&other",
    "./prompt.md?other&markdown-template",
    "./prompt.md?markdown-template=true",
    "./prompt.md?markdown-template#fragment",
  ])("rejects %s", (id) => {
    expect(parseMarkdownTemplateRequest(id)).toBeUndefined()
  })
})

it("renders a template module that imports the runtime it is given", () => {
  expect(renderMarkdownTemplateModule("Hi {{ data.name }}")).toContain(`from ${JSON.stringify(markdownTemplateRuntimeSpecifier)}`)
  expect(renderMarkdownTemplateModule("Hi", "/runtime.mjs")).toBe([
    `import { renderMarkdownTemplate as vitehubRenderMarkdownTemplate } from "/runtime.mjs"`,
    `const vitehubMarkdownTemplate = "Hi"`,
    "export default function render(data = {}) {",
    "  return vitehubRenderMarkdownTemplate(vitehubMarkdownTemplate, { data })",
    "}",
    "",
  ].join("\n"))
})

async function writeRuntimeStub(rootDir: string): Promise<string> {
  const runtime = join(rootDir, "runtime.mjs")
  await writeFile(runtime, "export const renderMarkdownTemplate = async (template, { data }) => template.replace(\"{{ data.name }}\", data.name)\n")
  return runtime
}

function esbuildRuntimeStub(runtime: string): EsbuildPlugin {
  return {
    name: "runtime-stub",
    setup(build) {
      build.onResolve({ filter: /^@vite-hub\/markdown-template$/ }, () => ({ path: runtime }))
    },
  }
}

function rolldownRuntimeStub(runtime: string): Rolldown.Plugin {
  return {
    name: "runtime-stub",
    resolveId(source) {
      if (source === markdownTemplateRuntimeSpecifier) return runtime
    },
  }
}

describe.each([
  ["esbuild", (entry: string, outfile: string, rootDir: string, runtime: string) => bundleEsbuildEntry(build, entry, outfile, { platform: "node", plugins: [esbuildRuntimeStub(runtime)], rootDir })],
  ["rolldown", (entry: string, outfile: string, rootDir: string, runtime: string) => bundleEsmEntry(entry, outfile, { format: "esm", platform: "node", plugins: [rolldownRuntimeStub(runtime)], rootDir })],
])("%s Markdown template imports", (_, bundle) => {
  it("compiles template files and the exact template query to render functions", async () => {
    const rootDir = await createTempDir()
    const runtime = await writeRuntimeStub(rootDir)
    const entry = join(rootDir, "entry.mjs")
    const outfile = join(rootDir, "bundle.mjs")
    await writeFile(join(rootDir, "greeting.template.md"), "Hello {{ data.name }}")
    await writeFile(join(rootDir, "farewell.md"), "Bye {{ data.name }}")
    await writeFile(entry, [
      `import greeting from "./greeting.template.md"`,
      `import farewell from "./farewell.md?markdown-template"`,
      `export default async name => [await greeting({ name }), await farewell({ name })]`,
      ``,
    ].join("\n"))

    await bundle(entry, outfile, rootDir, runtime)

    const loaded = await import(`${pathToFileURL(outfile).href}?t=${Date.now()}`) as { default: (name: string) => Promise<string[]> }
    await expect(loaded.default("ViteHub")).resolves.toEqual(["Hello ViteHub", "Bye ViteHub"])
  })

  it("does not compile a template query with extra parameters", async () => {
    const rootDir = await createTempDir()
    const runtime = await writeRuntimeStub(rootDir)
    const entry = join(rootDir, "entry.mjs")
    await writeFile(join(rootDir, "prompt.md"), "Hello {{ data.name }}")
    await writeFile(entry, 'import render from "./prompt.md?markdown-template&other"\nexport default render\n')

    await expect(bundle(entry, join(rootDir, "bundle.mjs"), rootDir, runtime)).rejects.toThrow(/prompt\.md/)
  })
})
