import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { build } from "esbuild"
import { describe, expect, it } from "vitest"

import type { Plugin as EsbuildPlugin } from "esbuild"
import type { Rolldown } from "vite"

import { bundleEsbuildEntry } from "../src/build/esbuild.ts"
import { markdownTemplateRuntimeSpecifier, parseMarkdownTemplateRequest, renderMarkdownTemplateModule } from "../src/build/markdown-template.ts"
import { bundleEsmEntry } from "../src/build/rolldown.ts"
import { tempProject, writeText } from "./support/temp.ts"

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
  return await writeText(join(rootDir, "runtime.mjs"), "export const renderMarkdownTemplate = async (template, { data }) => template.replace(\"{{ data.name }}\", data.name)\n")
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
    const rootDir = await tempProject("vitehub-internal-markdown-template-", {
      "greeting.template.md": "Hello {{ data.name }}",
      "farewell.md": "Bye {{ data.name }}",
      "entry.mjs": [
        `import greeting from "./greeting.template.md"`,
        `import farewell from "./farewell.md?markdown-template"`,
        `export default async name => [await greeting({ name }), await farewell({ name })]`,
        ``,
      ].join("\n"),
    })
    const runtime = await writeRuntimeStub(rootDir)
    const outfile = join(rootDir, "bundle.mjs")

    await bundle(join(rootDir, "entry.mjs"), outfile, rootDir, runtime)

    const loaded = await import(`${pathToFileURL(outfile).href}?t=${Date.now()}`) as { default: (name: string) => Promise<string[]> }
    await expect(loaded.default("ViteHub")).resolves.toEqual(["Hello ViteHub", "Bye ViteHub"])
  })

  it("does not compile a template query with extra parameters", async () => {
    const rootDir = await tempProject("vitehub-internal-markdown-template-", {
      "prompt.md": "Hello {{ data.name }}",
      "entry.mjs": 'import render from "./prompt.md?markdown-template&other"\nexport default render\n',
    })
    const runtime = await writeRuntimeStub(rootDir)

    await expect(bundle(join(rootDir, "entry.mjs"), join(rootDir, "bundle.mjs"), rootDir, runtime)).rejects.toThrow(/prompt\.md/)
  })
})
