import { execFile } from "node:child_process"
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { promisify } from "node:util"

import { describe, expect, it } from "vitest"

import { linkFixtureModules, startBuiltServer } from "./content-preview-fixture.ts"

describe("i18n in a built Nuxt app", () => {
  it("caches swr pages and API routes once per locale, and sends Vary", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "vitehub-i18n-nuxt-")))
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
          `  experimental: { inlineRouteRules: true },`,
          `  modules: [[viteHubNuxt, { host: "node", console: false, i18n: { locales: ["en", "es"] } }]],`,
          `  routeRules: {`,
          `    "/hello": { swr: 60 },`,
          `    "/api/greeting": { swr: 60 },`,
          `    "/api/stamp": { swr: 60 },`,
          `    "/api/own-varies": { cache: { maxAge: 60, varies: ["x-tenant"] } },`,
          `  },`,
          `  telemetry: false,`,
          `})`,
          ``,
        ].join("\n"),
        "app/app.vue": "<template><NuxtPage /></template>\n",
        "app/pages/hello.vue": [
          "<script setup lang=\"ts\">",
          "const { locale } = useLocale()",
          "</script>",
          "",
          "<template><p>locale={{ locale }}</p></template>",
          "",
        ].join("\n"),
        "app/pages/inline.vue": [
          "<script setup lang=\"ts\">",
          "defineRouteRules({ cache: { maxAge: 60, varies: ['x-region'] } })",
          "const { locale } = useLocale()",
          "</script>",
          "<template><p>locale={{ locale }}</p></template>",
        ].join("\n"),
        "server/api/greeting.ts": "import { getLocale } from 'vite-hub/i18n'\n\nexport default () => ({ locale: getLocale() })\n",
        "server/api/stamp.ts": "let calls = 0\n\nexport default () => ({ calls: ++calls })\n",
        "server/api/own-varies.ts": "import { getLocale } from 'vite-hub/i18n'\n\nexport default () => ({ locale: getLocale() })\n",
        "server/api/live-greeting.ts": "import { getLocale } from 'vite-hub/i18n'\n\nexport default () => ({ locale: getLocale() })\n",
        "server/api/proxy.ts": [
          "import { getLocale } from 'vite-hub/i18n'",
          "export default event => fetch(new URL('/api/upstream?locale=' + getLocale(), event.req.url))",
        ].join("\n"),
        "server/api/upstream.ts": [
          "export default event => new Response(new URL(event.req.url).searchParams.get('locale'), {",
          "  status: 201, statusText: 'Localized', headers: { vary: 'Origin', 'cache-control': 'public, max-age=60' },",
          "})",
        ].join("\n"),
        "server/api/handler-cache.ts": "import { defineCachedHandler } from 'nitro/cache'\nimport { getLocale } from 'vite-hub/i18n'\n\nexport default defineCachedHandler(() => ({ locale: getLocale() }), { maxAge: 60 })\n",
        "server/api/health.ts": "export default () => ({ ok: true })\n",
        "server/routes/__vitehub_fixture_ready.ts": "export default () => 'ok'\n",
      }
      for (const [path, source] of Object.entries(files)) {
        await mkdir(dirname(join(root, path)), { recursive: true })
        await writeFile(join(root, path), source)
      }
      await promisify(execFile)(process.execPath, [join(root, "node_modules/nuxt/bin/nuxt.mjs"), "build"], { cwd: root, env: { ...process.env, NODE_ENV: "production" } }).catch((error: Error & { stdout?: string }) => {
        throw new Error(`${error.message}\n${error.stdout ?? ""}`, { cause: error })
      })

      const server = await startBuiltServer(root, { NODE_ENV: "production" })
      try {
        const spanish = { "accept-language": "es-ES,es;q=0.9" }
        const english = { "accept-language": "en-US,en;q=0.9" }
        const cookie = { "accept-language": "es", "cookie": "locale=en" }
        const forged = { ...spanish, "x-vitehub-locale": "en" }
        const vary = (response: Response) => (response.headers.get("vary") ?? "").toLowerCase().split(",").map(name => name.trim()).filter(Boolean).sort()

        const page = async (path: string, headers: Record<string, string>) => {
          const response = await server.fetch(path, { headers })
          return { locale: /locale=(\w+)/.exec(await response.text())?.[1], vary: vary(response) }
        }
        const api = async (path: string, headers: Record<string, string>) => {
          const response = await server.fetch(path, { headers })
          return { ...await response.json() as Record<string, unknown>, vary: vary(response) }
        }
        const localeVary = ["accept-language", "cookie"]

        for (const [path, read] of [["/hello", page], ["/api/greeting", api]] as const) {
          const fetchLocale = (headers: Record<string, string>) => read(path, headers)
          expect(await fetchLocale(spanish), path).toEqual({ locale: "es", vary: localeVary })
          expect(await fetchLocale(english), path).toEqual({ locale: "en", vary: localeVary })
          expect(await fetchLocale(cookie), path).toEqual({ locale: "en", vary: localeVary })
          expect(await fetchLocale(forged), path).toEqual({ locale: "es", vary: localeVary })
          expect(await fetchLocale(spanish), path).toEqual({ locale: "es", vary: localeVary })
        }

        for (const [headers, locale] of [[spanish, "es"], [english, "en"], [spanish, "es"], [english, "en"]] as const) {
          expect.soft(await page("/inline", headers)).toEqual({ locale, vary: [...localeVary, "x-region"] })
          const upstream = await server.fetch("/api/proxy", { headers })
          expect(upstream.status).toBe(201)
          expect(upstream.statusText).toBe("Localized")
          expect(upstream.headers.get("cache-control")).toBe("public, max-age=60")
          expect.soft(vary(upstream)).toEqual([...localeVary, "origin"])
          expect(await upstream.text()).toBe(locale)
        }

        expect(await api("/api/stamp", spanish)).toMatchObject({ calls: 1 })
        expect(await api("/api/stamp", spanish)).toMatchObject({ calls: 1 })
        expect(await api("/api/stamp", english)).toMatchObject({ calls: 2 })

        expect(await api("/api/handler-cache", spanish)).toEqual({ locale: "es", vary: localeVary })
        expect(await api("/api/handler-cache", english)).toEqual({ locale: "en", vary: localeVary })
        expect(await api("/api/live-greeting", english)).toEqual({ locale: "en", vary: localeVary })
        expect(await api("/api/health", english)).toEqual({ ok: true, vary: [] })

        expect(await api("/api/own-varies", spanish)).toEqual({ locale: "es", vary: [...localeVary, "x-tenant"] })
        expect(await api("/api/own-varies", english)).toEqual({ locale: "en", vary: [...localeVary, "x-tenant"] })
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
