import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { Miniflare } from "miniflare"
import { createBuilder } from "vite"
import { expect, it } from "vitest"

import { vitehub } from "../src/index.ts"
import { linkFixtureModules } from "./content-preview-fixture.ts"

it("keeps Cloudflare request metadata on uncached routes when i18n sets the locale header", async () => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-i18n-cloudflare-"))
  try {
    await linkFixtureModules(root)
    await writeFile(join(root, "package.json"), JSON.stringify({ private: true, type: "module" }))
    await mkdir(join(root, "server/api"), { recursive: true })
    await writeFile(join(root, "server/api/metadata.ts"), `
      import { getRequestIP } from 'h3'
      export default event => new Response(null, { headers: {
        'x-client-ip': getRequestIP(event) ?? '',
        'x-client-country': event.req.cf?.country ?? '',
        'x-resolved-locale': event.req.headers.get('x-vitehub-locale') ?? '',
      } })
    `)
    const builder = await createBuilder({ logLevel: "silent", plugins: [vitehub({ host: "cloudflare", i18n: { locales: ["en", "es"] } })], root })
    await builder.buildApp()

    const server = join(root, ".output/server")
    const files = await readdir(server, { recursive: true })
    const worker = new Miniflare({
      cf: { country: "NZ" },
      compatibilityDate: "2026-04-20",
      compatibilityFlags: ["nodejs_compat"],
      modules: ["index.mjs", ...files.filter(file => file.endsWith(".mjs") && file !== "index.mjs")].map(file => ({ path: join(server, file), type: "ESModule" as const })),
      modulesRoot: server,
    })
    try {
      for (const method of ["GET", "HEAD"]) {
        const response = await worker.dispatchFetch("http://localhost/api/metadata", {
          method,
          headers: { "accept-language": "es", "cf-connecting-ip": "192.0.2.10" },
        })
        expect(response.status).toBe(200)
        expect(response.headers.get("x-client-ip")).toBe("192.0.2.10")
        expect(response.headers.get("x-client-country")).toBe("NZ")
        expect(response.headers.get("x-resolved-locale")).toBe("es")
        expect(response.headers.get("vary")).toBeNull()
      }
    }
    finally {
      await worker.dispose()
    }
  }
  finally {
    await rm(root, { force: true, recursive: true, maxRetries: 3 })
  }
}, 300_000)
