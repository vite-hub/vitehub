import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { VITEHUB_NUXT_HINTS } from "@vite-hub/internal/hints"
import { toMarkdown } from "my-bad"
import { build, createNitro } from "nitro/builder"
import { describe, expect, it, onTestFinished, vi } from "vitest"

import { kvErrorDiagnostics } from "../../kv/src/error-diagnostics.ts"
import { errorLogVitePlugin, resultErrorVitePlugin } from "../src/error-log-vite.ts"
import { createErrorReport } from "../src/error-report.ts"

const kvErrors = fileURLToPath(new URL("../../kv/src/error-diagnostics.ts", import.meta.url))

describe("createErrorReport", () => {
  it("heads a ViteHub error with its code, why, fix, and docs link, and the agent prompt carries them", async () => {
    const error = kvErrorDiagnostics.KV_INVALID_KEY({ key: "notes/../secrets" })
    const report = await createErrorReport(error, { cwd: process.cwd() })
    expect(report).toMatchObject({ name: "KV_INVALID_KEY", code: "KV_INVALID_KEY", message: error.why, hint: error.fix, docsUrl: error.docs })
    const prompt = toMarkdown(report)
    for (const text of [error.code, error.why, error.fix!, error.docs!]) expect(prompt).toContain(text)
  })
})

async function configure(root: string, command: "serve" | "build", config: Record<string, unknown> = {}) {
  const viteConfig = { root, nitro: {}, ...config }
  for (const plugin of [errorLogVitePlugin(true), resultErrorVitePlugin(true)]) {
    if (typeof plugin.config !== "function") throw new TypeError("Expected a config hook.")
    await plugin.config.call({} as never, viteConfig, { command, mode: command === "serve" ? "development" : "production" })
  }
  return viteConfig.nitro
}

describe("generated error report", () => {
  it("keeps the framework error page of a Nuxt app", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-error-report-nuxt-"))
    onTestFinished(() => rm(root, { force: true, recursive: true }))
    const config = await configure(root, "serve", { [VITEHUB_NUXT_HINTS]: true })
    const nitro = await createNitro({ ...config, rootDir: root, dev: true, devServer: { runner: "node-worker" }, logLevel: 0 })
    onTestFinished(() => nitro.close())
    await nitro.hooks.callHook("build:before", nitro)
    const handler = await readFile(join(root, ".vitehub/nitro/result-error-handler.mjs"), "utf8")
    expect(handler).toContain("serializeReport")
    expect(handler).not.toContain("renderPage")
  })

  it.each([true, false])("answers one report as a page, terminal text, and JSON in development only (dev: %s)", async (dev) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-error-report-"))
    onTestFinished(() => rm(root, { force: true, recursive: true }))
    await writeFile(join(root, "entry.mjs"), `import { useNitroApp } from "nitro/app"; export const fetch = useNitroApp().fetch`)
    await writeFile(join(root, "read-note.mjs"), [
      `import { kvErrorDiagnostics } from "@vite-hub/kv/error-diagnostics"`,
      `export default () => { throw kvErrorDiagnostics.KV_INVALID_KEY({ key: "notes/../secrets" }) }`,
    ].join("\n"))
    const nitroConfig = await configure(root, dev ? "serve" : "build")
    const nitro = await createNitro({
      ...nitroConfig,
      rootDir: root,
      dev,
      preset: "node-middleware",
      entry: join(root, "entry.mjs"),
      logLevel: 0,
      alias: {
        "vite-hub/runtime": fileURLToPath(import.meta.resolve("@vite-hub/runtime")),
        "@vite-hub/kv/error-diagnostics": kvErrors,
      },
      handlers: [{ route: "/api/note", handler: join(root, "read-note.mjs") }],
    })
    onTestFinished(() => nitro.close())
    if (dev) {
      const compiled = new Promise<void>((resolve, reject) => {
        nitro.hooks.hookOnce("compiled", () => resolve())
        nitro.hooks.hookOnce("dev:error", reject)
      })
      await Promise.all([build(nitro), compiled])
      await nitro.close()
    }
    else await build(nitro)
    const app: { fetch(request: Request): Promise<Response> } = await import(pathToFileURL(join(nitro.options.output.serverDir, "index.mjs")).href)
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const error = kvErrorDiagnostics.KV_INVALID_KEY({ key: "notes/../secrets" })

    const json = await app.fetch(new Request("https://app.test/api/note", { headers: { accept: "application/json" } }))
    expect(json.status).toBe(400)
    const page = await app.fetch(new Request("https://app.test/api/note", { headers: { accept: "text/html" } }))

    if (!dev) {
      expect(await json.json()).toEqual({ code: "KV_INVALID_KEY" })
      expect(await page.text()).not.toContain("KV_INVALID_KEY")
      return
    }
    expect(page.status).toBe(400)
    const body = await json.json()
    expect(body).toMatchObject({ code: "KV_INVALID_KEY", why: error.why, fix: error.fix, report: { code: "KV_INVALID_KEY", message: error.why, hint: error.fix } })
    expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8")
    const html = await page.text()
    expect(html).toContain("KV_INVALID_KEY")
    expect(html).toContain("Copy prompt for an agent")
    const terminal = await vi.waitFor(() => {
      const line = log.mock.calls.map(([text]) => String(text)).find(text => text.startsWith("[vitehub] Unhandled error in GET /api/note"))
      if (!line) throw new Error("The error log printed no report.")
      return line
    })
    expect(terminal).toContain("KV_INVALID_KEY")
    expect(terminal).toContain("users:alice")
  }, 30_000)
})
