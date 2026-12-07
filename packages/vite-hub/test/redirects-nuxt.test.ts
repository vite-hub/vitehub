import { execFile } from "node:child_process"
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { promisify } from "node:util"

import { describe, expect, it } from "vitest"

import { linkFixtureModules, startBuiltServer } from "./content-preview-fixture.ts"

describe("redirects in a built Nuxt app", () => {
  it("with trailingSlash 'add', prerenders pages with content, keeps SSR fetches, and still redirects visitors", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "vitehub-redirects-nuxt-")))
    try {
      await linkFixtureModules(root, { nuxt: dirname(createRequire(import.meta.url).resolve("nuxt/package.json")) })
      const files: Record<string, string> = {
        "package.json": JSON.stringify({ private: true, type: "module" }),
        "nuxt.config.ts": [
          `import viteHubNuxt from "vite-hub/nuxt"`,
          ``,
          `export default defineNuxtConfig({`,
          `  compatibilityDate: "2026-10-01",`,
          `  devtools: { enabled: false },`,
          `  modules: [[viteHubNuxt, { host: "node", console: false, redirects: { trailingSlash: "add" } }]],`,
          `  nitro: { prerender: { routes: ["/about"], crawlLinks: false } },`,
          `  telemetry: false,`,
          `})`,
          ``,
        ].join("\n"),
        "app/app.vue": "<template><NuxtPage /></template>\n",
        "app/pages/about.vue": "<template><h1>About us</h1></template>\n",
        "app/pages/report.vue": [
          "<script setup lang=\"ts\">",
          "const { data } = await useFetch<{ message: string }>(\"/data\")",
          "</script>",
          "",
          "<template><p>{{ data?.message ?? \"no data\" }}</p></template>",
          "",
        ].join("\n"),
        "server/routes/data.ts": "export default () => ({ message: 'loaded on the server' })\n",
        "server/routes/__vitehub_fixture_ready.ts": "export default () => 'ok'\n",
      }
      for (const [path, source] of Object.entries(files)) {
        await mkdir(dirname(join(root, path)), { recursive: true })
        await writeFile(join(root, path), source)
      }
      await promisify(execFile)(process.execPath, [join(root, "node_modules/nuxt/bin/nuxt.mjs"), "build"], { cwd: root, env: { ...process.env, NODE_ENV: "production" } }).catch((error: Error & { stdout?: string }) => {
        throw new Error(`${error.message}\n${error.stdout ?? ""}`, { cause: error })
      })

      expect(await readFile(join(root, ".output/public/about/index.html"), "utf8")).toContain("About us")

      const server = await startBuiltServer(root, { NODE_ENV: "production" })
      try {
        const where = (response: Response) => [response.status, response.headers.get("location")]
        const origin = `http://127.0.0.1:${server.port}`
        expect(where(await server.fetch("/about", { redirect: "manual" }))).toEqual([301, `${origin}/about/`])
        expect(where(await server.fetch("/about", { redirect: "manual", headers: { "x-nitro-prerender": "/about" } }))).toEqual([301, `${origin}/about/`])
        expect(await (await server.fetch("/about/")).text()).toContain("About us")

        expect(where(await server.fetch("/report", { redirect: "manual" }))).toEqual([301, `${origin}/report/`])
        expect(await (await server.fetch("/report/")).text()).toContain("loaded on the server")
        expect(where(await server.fetch("/data", { redirect: "manual" }))).toEqual([301, `${origin}/data/`])
      }
      finally {
        await server.close()
      }
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  }, 300_000)
})
