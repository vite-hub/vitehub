import { describe, expect, it } from "vitest"

import { runMigration } from "../src/index.ts"
import { viteHubServer } from "../src/vite-hub-server/index.ts"
import { dryRun } from "./support/codemod.ts"
import { createApp as makeApp } from "./support/temp.ts"

const manifest = JSON.stringify({ dependencies: { "vite-hub": "^0.9.0", h3: "^2.0.8" } })
const serverExport = {
  "node_modules/vite-hub/package.json": JSON.stringify({ name: "vite-hub", version: "0.9.0", exports: { "./server": { import: "./server.js" } } }),
  "node_modules/vite-hub/server.js": "export {}\n",
}

function createApp(files: Record<string, string>) {
  return makeApp({ "package.json": manifest, ...serverExport, ...files })
}

async function migrate(files: Record<string, string>) {
  return dryRun("vite-hub-server", await createApp(files))
}

describe("vite-hub-server", () => {
  it("keeps nested public and static routes in scratch migrations", async () => {
    const routes = ["server/api/public/ping.ts", "server/api/static/ping.ts"]
    const cwd = await createApp({
      ...Object.fromEntries(routes.map(path => [path, "export { readBody } from 'nitro/h3'\n"])),
      "server/caller.ts": 'import { requireCaller } from "vite-hub/auth/server"\nexport async function read(event: Event, checkCaller: unknown) { const [error] = await requireCaller(event); return [error, checkCaller] }\n',
    })
    const migration = await runMigration({ cwd, dryRun: true })
    expect(migration.steps.length).toBeGreaterThan(1)
    expect(migration.edits.map(edit => edit.path)).toEqual(expect.arrayContaining(routes))
  })

  it("moves h3 and nitro/h3 sources and keeps the specifiers and quotes", async () => {
    const { run, after } = await migrate({
      "server/api/a.get.ts": "import { defineEventHandler, HTTPError } from \"h3\"\nimport type { H3Event } from 'nitro/h3'\n\nexport default defineEventHandler(() => new HTTPError({ status: 404 }))\n",
      "server/utils/b.ts": "export { readBody as body } from \"nitro/h3\"\nexport * from 'h3'\nconst lazy = () => import(\"h3\")\n",
      "server/api/c.ts": "import { kv } from \"vite-hub/kv\"\nimport { other } from \"h3-other\"\nconst text = \"h3\"\n",
    })
    expect(after("server/api/a.get.ts")).toBe("import { defineEventHandler, HTTPError } from \"vite-hub/server\"\nimport type { H3Event } from 'vite-hub/server'\n\nexport default defineEventHandler(() => new HTTPError({ status: 404 }))\n")
    expect(after("server/utils/b.ts")).toBe("export { readBody as body } from \"vite-hub/server\"\nexport * from 'vite-hub/server'\nconst lazy = () => import(\"h3\")\n")
    expect(run.result.edits.map(edit => edit.path)).not.toContain("server/api/c.ts")
    expect(run.result.summary).toBe("moved the H3 imports of 2 file(s) to vite-hub/server")
  })

  it("does nothing for an app without vite-hub", async () => {
    const { run } = await migrate({ "package.json": JSON.stringify({ dependencies: { h3: "^2.0.8" } }), "server/a.ts": "import { defineEventHandler } from \"h3\"\n" })
    expect(run.result.edits).toEqual([])
    expect(await viteHubServer.detect({ cwd: await createApp({ "package.json": JSON.stringify({ dependencies: { h3: "^2.0.8" } }), "server/a.ts": "import \"h3\"\n" }) })).toBeUndefined()
  })

  it("leaves H3 1 imports for manual migration in both codemod modes", async () => {
    const { cwd, run, after } = await migrate({
      "package.json": JSON.stringify({ dependencies: { "vite-hub": "^0.9.0", h3: "^1.15.0" } }),
      "server/api/route.ts": "export { isStream } from 'h3'\nexport { readBody } from 'nitro/h3'\n",
      "server/utils/stream.ts": "import { isStream } from 'h3'\nexport { isStream }\n",
    })
    expect(after("server/api/route.ts")).toBe("export { isStream } from 'h3'\nexport { readBody } from 'vite-hub/server'\n")
    expect(after("server/utils/stream.ts")).toBeUndefined()
    expect(run.result.followUps.map(followUp => followUp.file)).toEqual(["server/api/route.ts", "server/utils/stream.ts"])

    const migration = await runMigration({ cwd, dryRun: true })
    expect(migration.edits.map(edit => edit.after)).toEqual(run.result.edits.map(edit => edit.after))
    expect(migration.steps.find(step => step.codemod === viteHubServer)?.result?.followUps).toEqual(run.result.followUps)
  })

  it("reports bare imports when the declared range allows both H3 1 and H3 2", async () => {
    const { cwd, run } = await migrate({
      "package.json": JSON.stringify({ dependencies: { "vite-hub": "^0.9.0", h3: "^1.15.0 || ^2.0.8" } }),
      "server/route.ts": "import { isStream } from 'h3'\n",
    })
    expect(run.result.edits).toEqual([])
    expect(run.result.followUps).toEqual([expect.objectContaining({ file: "server/route.ts" })])
    const migration = await runMigration({ cwd, dryRun: true })
    expect(migration.steps.find(step => step.codemod === viteHubServer)?.result?.followUps).toEqual(run.result.followUps)
  })

  it("detects an app that imports h3 and stops once the imports moved", async () => {
    const stale = await createApp({ "server/a.ts": "import { defineEventHandler } from \"nitro/h3\"\n" })
    expect(await viteHubServer.detect({ cwd: stale })).toEqual({ reason: "server/a.ts imports from h3 or nitro/h3" })
    const clean = await createApp({ "server/a.ts": "import { defineEventHandler } from \"vite-hub/server\"\n" })
    expect(await viteHubServer.detect({ cwd: clean })).toBeUndefined()
  })

  it("leaves routes alone and reports an upgrade for a pinned release without the server export", async () => {
    const { cwd, run } = await migrate({
      "package.json": JSON.stringify({ dependencies: { "vite-hub": "0.8.0", nitro: "^3.0.261103-rc", nuxt: "^4.7.0" } }),
      "node_modules/vite-hub/package.json": JSON.stringify({ name: "vite-hub", version: "0.8.0", exports: { ".": "./index.js" } }),
      "server/api/health.get.ts": "import { defineEventHandler } from 'nitro/h3'\n",
    })
    expect(run.result.edits).toEqual([])
    expect(run.result.nextSteps.join(" ")).toContain("Upgrade vite-hub")

    const migration = await runMigration({ cwd, dryRun: true })
    expect(migration.edits).toEqual([])
    expect(migration.steps.find(step => step.codemod === viteHubServer)?.result?.nextSteps.join(" ")).toContain("Upgrade vite-hub")
  })

  it("only detects and migrates files within the selected package", async () => {
    const nested = {
      "packages/standalone/package.json": JSON.stringify({ dependencies: { h3: "^2.0.8" } }),
      "packages/standalone/route.ts": "import 'h3'\n",
    }
    expect(await viteHubServer.detect({ cwd: await createApp(nested) })).toBeUndefined()

    const { cwd, run } = await migrate({ ...nested, "server/route.ts": "import 'h3'\n" })
    expect(run.result.edits.map(edit => edit.path)).toEqual(["server/route.ts"])
    const migration = await runMigration({ cwd, dryRun: true })
    expect(migration.edits.map(edit => edit.path)).toEqual(["server/route.ts"])
  })

  it("reports a file that does not parse", async () => {
    const { run } = await migrate({ "server/bad.ts": "import { x } from \"h3\"\nconst = \n" })
    expect(run.result.edits).toEqual([])
    expect(run.result.followUps.map(followUp => followUp.file)).toEqual(["server/bad.ts"])
  })
})
