import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { H3Event } from "h3"
import ts from "typescript"
import { describe, expect, it, onTestFinished } from "vitest"

import { installStandardContext } from "../src/_internal/runtime/internal/h3.ts"
import { renderStandardContextNitroPlugin, renderStandardContextTypes } from "../src/standard-context-vite.ts"

type RequestHook = (event: H3Event) => void

/** Evaluate the generated plugin with an installer and return the plugin. */
function generatedPlugin(installer: (event: H3Event) => void = installStandardContext): (app: unknown) => void {
  const source = renderStandardContextNitroPlugin()
    .replace(/^import \{ installStandardContext \} from .*$/m, "")
    .replace("export default function", "return function")
  // eslint-disable-next-line no-new-func -- evaluates the generated module body without a loader.
  return new Function("installStandardContext", source)(installer) as (app: unknown) => void
}

/** Run the generated plugin on Nitro 3's hook shape and return its `request` hook. */
function requestHook(): RequestHook {
  const requestHooks: RequestHook[] = []
  generatedPlugin()({ hooks: {
    _hooks: { request: requestHooks },
    hook: (name: string, handler: RequestHook) => {
      if (name === "request") requestHooks.push(handler)
    },
  } })
  return (event) => {
    for (const handler of requestHooks) handler(event)
  }
}

describe("generated Standard Context Nitro plugin", () => {
  it("sets `~standard` on each request event", () => {
    const request = new Request("https://app.test/api")
    const event = new H3Event(request)
    requestHook()(event)
    expect(event["~standard"].req).toBe(request)
    expect(event["~standard"].vendor).toBe("h3")
  })

  it("prepends the installer before existing Nitro 3 request hooks", () => {
    const event = new H3Event(new Request("https://app.test/api"))
    const hooks: RequestHook[] = [(request) => {
      expect(request["~standard"].req).toBe(request.req)
    }]
    generatedPlugin()({ hooks: { _hooks: { request: hooks }, hook: () => undefined } })
    for (const handler of hooks) handler(event)
  })
})

describe("generated Standard Context declaration", () => {
  async function nuxtServerHandlerDiagnostics(declaration: string): Promise<string> {
    const directory = await mkdtemp(join(import.meta.dirname, ".standard-context-types-"))
    onTestFinished(() => rm(directory, { force: true, recursive: true }))
    const types = join(directory, "standard-context-types.d.ts")
    const handler = join(directory, "handler.ts")
    await Promise.all([
      writeFile(types, declaration),
      writeFile(handler, [
        `import { defineHandler } from "nuxt/server"`,
        `import type { ViteHubContext } from "@vite-hub/runtime"`,
        "declare function serverHelper(event: ViteHubContext): string",
        "export default defineHandler(event => serverHelper(event))",
        "",
      ].join("\n")),
    ])
    const options: ts.CompilerOptions = {
      allowImportingTsExtensions: true,
      module: ts.ModuleKind.Preserve,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      noEmit: true,
      skipLibCheck: true,
      strict: true,
      target: ts.ScriptTarget.ESNext,
      types: [],
    }
    const host = ts.createCompilerHost(options)
    const program = ts.createProgram([types, handler], options, host)
    return ts.formatDiagnostics(program.getSemanticDiagnostics(program.getSourceFile(handler)), host)
  }

  it("lets a nuxt/server handler pass its event to a server helper in a Nuxt app", async () => {
    expect(await nuxtServerHandlerDiagnostics(renderStandardContextTypes(true))).toBe("")
  }, 60_000)

  it("leaves the nuxt/server event alone outside Nuxt", async () => {
    expect(renderStandardContextTypes(false)).not.toContain("nuxt/schema")
    expect(await nuxtServerHandlerDiagnostics(renderStandardContextTypes(false))).toContain("RequestEvent")
  }, 60_000)
})
