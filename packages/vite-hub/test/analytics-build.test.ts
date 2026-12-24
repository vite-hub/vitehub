import { delimiter, join } from "node:path"

import { createBuilder } from "vite"
import { expect, it } from "vitest"

import { vitehub } from "../src/index.ts"
import { startBuiltServer } from "./content-preview-fixture.ts"
import { createProject, path } from "./support/content-cms.ts"

it("records browser events in a built app with Auth under a base path", async () => {
  const root = await createProject({
    "index.html": "<!doctype html><html><head><title>Fixture</title></head><body><main>ok</main></body></html>\n",
    "package.json": JSON.stringify({ name: "analytics-build", private: true, type: "module" }),
    "server/auth.ts": "import { defineAuth } from 'vite-hub/auth'\nexport default defineAuth({ database: 'memory', emailAndPassword: { enabled: true } })\n",
    "server/routes/count.ts": "import { analytics } from 'vite-hub/analytics'\nexport default async () => Response.json(await analytics.query({ by: 'path' }))\n",
  })
  process.chdir(root)
  process.env.PATH = `${join(import.meta.dirname, "../node_modules/.bin")}${delimiter}${path}`
  const { nitro } = (await import("nitro/vite" as string)) as { nitro: () => unknown }
  const builder = await createBuilder({
    base: "/docs/",
    cacheDir: `${root}.vite-cache`,
    logLevel: "silent",
    plugins: [vitehub({ analytics: { driver: "kv" }, auth: true, console: false, host: "node", kv: true }), nitro() as never],
    root,
  } as never)
  await builder.buildApp()

  const server = await startBuiltServer(root, { NODE_ENV: "development" })
  try {
    const origin = `http://127.0.0.1:${server.port}`
    const sent = await server.fetch("/docs/_vitehub/analytics", {
      body: JSON.stringify({ name: "pageview", props: {}, referrer: "", url: `${origin}/docs/pricing` }),
      headers: { "content-type": "application/json", origin, "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/143.0" },
      method: "POST",
    })
    expect(sent.status).toBe(204)
    expect(await (await server.fetch("/docs/count")).json()).toMatchObject([null, [{ group: "/docs/pricing", value: 1 }]])
  }
  finally {
    await server.close()
  }
}, 180_000)
